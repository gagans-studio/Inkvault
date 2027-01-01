import { ServiceStatus } from "./service-status";
import { AttachmentStore } from "./attachments";
import { join, relative } from "node:path";
import { createApp } from "./app";
import { tailscaleEnv } from "./auth";
import { config, intervalLabel } from "./config";
import { Hub } from "./hub";
import { Notifier, approvalKey, approvalNotice, replyNotice, runKey, runNotice } from "./notify";
import { NotifyFeed } from "./notify-feed";
import { AppSettings } from "./settings";
import { ShareStore } from "./share";
import { MemoStore, moveSecretMemosToVault } from "./memos";
import { TaskStore } from "./tasks";
import { ProjectStore } from "./projects";
import { WebPush } from "./webpush";
import { HabitStore } from "./habits";
import { AgentOps } from "./agent-ops";
import { BeeperClient } from "./beeper";
import { BeeperIntake } from "./beeper-intake";
import { MailIntake } from "./mail-intake";
import { MailClient } from "./mail";
import { BrowserSessions, commandLauncher } from "./browser";
import { ReplyDrafts } from "./replies";
import { AgentProfiles } from "./agent-profiles";
import { chmodSync, readFileSync, rmSync } from "node:fs";
import { Store } from "./store";
import { TaskChat } from "./task-chat";
import { FREE_CHAT_ID } from "../shared/task-chat";

const store = new Store(join(config.dataDir, "inkvault.db"));
const feed = new NotifyFeed(store.db);
const notifier = new Notifier(config, store, feed);
// Web Push の差出人は住所が要る（Apple は localhost を断る）
const webPush = new WebPush(store.db, config.publicUrl || config.repoUrl || "https://github.com/gagans-studio/Inkvault");
webPush.attach(feed);
const hub = new Hub(config, store, notifier);

// 認証なしの開発モードを、外に出さない
if (config.devNoAuth && (!["127.0.0.1", "localhost", "::1"].includes(config.host) || config.tailscaleSock)) {
  console.error("INKVAULT_DEV_NO_AUTH は 127.0.0.1 でだけ使える（Tailscale の入口とは併用しない）");
  process.exit(1);
}

if (!config.devNoAuth && config.allowedLogins.length === 0) {
  console.warn("INKVAULT_ALLOWED_LOGINS が空なので、tailnet からのアクセスはすべて 403 になる");
}

hub.start();

// serveStatic は cwd からの相対パスを取る
const webRoot = relative(process.cwd(), join(import.meta.dir, "../../dist/web")) || ".";
config.ownerName = new AppSettings(store.db).get("owner") ?? config.ownerName;
const shares = new ShareStore(join(config.dataDir, "shares"));
const attachments = new AttachmentStore(store.db, join(config.dataDir, "attachments"));
setInterval(() => shares.sweep(), 3600_000);
const memos = new MemoStore(store.db);
const vault = new MemoStore(store.db, "vault");
// 前の版の E2EE のメモ（memos の secret = 1）を vault へ移す
{
  const moved = moveSecretMemosToVault(store.db);
  if (moved > 0) console.log(`inkvault: E2EE のメモ ${moved} 件を vault へ移した`);
}
const tasks = new TaskStore(store.db, config.taskRefPrefix);
const projects = new ProjectStore(store.db, memos, tasks);
const habits = new HabitStore(store.db);
hub.setTasks(tasks);
const agentProfiles = new AgentProfiles(store.db, join(config.dataDir, "avatars"), () => hub.changed());
hub.setProfiles(agentProfiles);
config.nameOf = (id) => hub.agents().find((p) => p.id.toLowerCase() === id.toLowerCase())?.name ?? id;
const replies = new ReplyDrafts(store.db);
const browser = config.browserCmd.trim() ? new BrowserSessions(commandLauncher(config.browserCmd.trim().split(/\s+/))) : undefined;
if (browser) {
  // 止めるときは、開いているブラウザも閉じる（プロファイルを残さない）
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => void browser.closeAll().finally(() => process.exit(0)));
}
const status = new ServiceStatus();
const mail = config.mailCmd.trim() ? new MailClient(config.mailCmd.trim().split(/\s+/)) : undefined;
// メールの未読を、見回りを待たずにタスクにする（INKVAULT_MAIL_INTAKE_ACCOUNTS があるときだけ。INKVAULT_MAIL_CMD が要る）
if (mail && config.mailIntakeAccounts.length) {
  const intake = new MailIntake(mail, config.mailIntakeAccounts, tasks, new AppSettings(store.db));
  let polling = false;
  const pollMail = async () => {
    if (polling) return;
    polling = true;
    try {
      const r = await intake.poll();
      for (const e of r.errors) console.warn(`mail-intake: ${e}`);
      if (r.errors.length) status.fail("mail", r.errors.join(" / "));
      else status.ok("mail", `${config.mailIntakeAccounts.join("・")} を ${config.mailIntakeMin} 分おきに取り込み中`);
      if (r.created + r.reopened > 0) {
        console.log(`mail-intake: タスク ${r.created} 件・開き直し ${r.reopened} 件${r.deferred ? `（${r.deferred} 件は次の回）` : ""}`);
        hub.changed();
      }
    } catch (e) {
      console.warn(`mail-intake: ${e instanceof Error ? e.message : String(e)}`);
      status.fail("mail", e instanceof Error ? e.message : String(e));
    } finally {
      polling = false;
    }
  };
  setTimeout(pollMail, 25_000);
  setInterval(pollMail, config.mailIntakeMin * 60_000);
}
const beeper = config.beeperCmd.trim() ? new BeeperClient(config.beeperCmd.trim().split(/\s+/)) : undefined;
// Beeper の未読を、見回りを待たずにタスクにする（INKVAULT_BEEPER_INTAKE=1 のときだけ。返信欄の INKVAULT_BEEPER_CMD が要る）
if (beeper && config.beeperIntake) {
  const intake = new BeeperIntake(beeper, tasks, new AppSettings(store.db));
  let polling = false;
  const pollBeeper = async () => {
    if (polling) return; // 前の回が終わっていなければ重ねない
    polling = true;
    try {
      const r = await intake.poll();
      if (r.error) {
        console.warn(`beeper-intake: ${r.error}`);
        status.fail("beeper", r.error);
      } else status.ok("beeper", `${intervalLabel(config.beeperIntakeSec)}おきに取り込み中`);
      if (r.error) {
        // 失敗は上で記録した
      } else if (r.created + r.reopened > 0) {
        console.log(`beeper-intake: タスク ${r.created} 件・開き直し ${r.reopened} 件${r.deferred ? `（${r.deferred} 件は次の回）` : ""}`);
        hub.changed();
      }
    } catch (e) {
      console.warn(`beeper-intake: ${e instanceof Error ? e.message : String(e)}`);
      status.fail("beeper", e instanceof Error ? e.message : String(e));
    } finally {
      polling = false;
    }
  };
  setTimeout(pollBeeper, 20_000);
  setInterval(pollBeeper, config.beeperIntakeSec * 1000);
}
// 番号の無いタスク（番号を付ける仕組みの前に作られたもの）に番号を付ける
const assignRefs = () => {
  if (tasks.assignRefs() > 0) hub.changed();
};
setTimeout(assignRefs, 15_000);
setInterval(assignRefs, 10 * 60_000);
const chat = new TaskChat({ url: config.hermesUrl, key: config.hermesKey, keys: config.hermesKeys, defaultAgent: config.hermesDefaultAgent, maxRunMs: config.chatMaxMin * 60_000, maxRuns: config.chatMaxRuns, sessions: new AppSettings(store.db), photos: async (id) => { const r = await attachments.read(id); return r ? { mime: r.meta.mime, data: r.data } : null; }, onOutcome: (ok, detail) => (ok ? status.ok("agent", detail) : status.fail("agent", detail)), onReply: (taskId, agent, text, watched) => {
    // タスクに結び付けない会話（チャットの画面）は、未読・通知の相手になるタスクが無い
    if (taskId === FREE_CHAT_ID) return;
    tasks.markUnread(taskId);
    const t = tasks.get(taskId);
    if (t && !watched) feed.add(replyNotice(config, t, agent, text));
    hub.changed();
  },
  onRun: (taskId, agent, running) => {
    const t = tasks.get(taskId);
    if (!t) return;
    if (running) feed.add(runNotice(config, t, agent));
    else feed.clear(runKey(taskId));
  },
  onApproval: (taskId, agent, requestId, what) => {
    const t = tasks.get(taskId);
    if (what === null) feed.clear(approvalKey(requestId));
    else if (t) feed.add(approvalNotice(config, t, agent, requestId, what));
  } });
const ops = new AgentOps(memos, tasks, () => hub.changed(), habits, agentProfiles, projects, replies, browser ?? null, chat, attachments);
status.enable("mail", !!mail && config.mailIntakeAccounts.length > 0, "取り込みの設定が無い");
status.enable("beeper", !!beeper && config.beeperIntake, "取り込みの設定が無い");
status.enable("agent", chat.enabled, "エージェントの鍵が無い");
const app = createApp(config, hub, store, webRoot, { chat, beeper, mail, browser, replies, shares, status, attachments, agentRun: (op, args, author) => ops.run(op, args, author), memos, vault, tasks, habits, webPush, projects, feed });

export default {
  hostname: config.host,
  port: config.port,
  fetch: app.fetch,
  idleTimeout: 0,
  maxRequestBodySize: 160 * 1024 * 1024, // 添付は合計100MBまで（既定は128MB）
};

console.log(`inkvault: http://${config.host}:${config.port}`);

// Tailscale の入口（tailscale serve --https=8443 unix:<ソケット>）。ソケットは 0660・持ち主はアプリ（tailscaled は root なので開ける）
if (config.tailscaleSock) {
  // VPS 自身の tailnet の住所。読めなければ Tailscale の入口は全部断る（fail closed）
  const ips = Bun.spawnSync(["tailscale", "ip"], { stdout: "pipe", stderr: "pipe" });
  const self = ips.exitCode === 0 ? ips.stdout.toString().split(/\s+/).map((s) => s.trim().toLowerCase()).filter(Boolean) : [];
  config.tailscaleSelfIps = self.length ? self : ["*"];
  if (!self.length) console.error("tailscale ip が読めない: Tailscale の入口はすべて断る");
  rmSync(config.tailscaleSock, { force: true });
  // SSE（/api/stream）を切らないよう idleTimeout は 0（TCP と同じ）。Bun の型は unix のとき idleTimeout を許さないが、実際には効く
  // （server.timeout(req, 0) では切れた。2026-11-04 に curl --unix-socket で 35 秒以上つながることを確認）
  const tsOptions = { unix: config.tailscaleSock, fetch: (req: Request) => app.fetch(req, tailscaleEnv()), idleTimeout: 0, maxRequestBodySize: 160 * 1024 * 1024 };
  Bun.serve(tsOptions as unknown as Parameters<typeof Bun.serve>[0]);
  chmodSync(config.tailscaleSock, 0o660);
  console.log(`Tailscale の入口: ${config.tailscaleSock}`);
}
