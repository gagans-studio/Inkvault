import { syncAgentAvatars } from "./agent-avatars";
import { join, relative } from "node:path";
import { createApp } from "./app";
import { tailscaleEnv } from "./auth";
import { config } from "./config";
import { Hub } from "./hub";
import { Notifier } from "./notify";
import { NotifyFeed } from "./notify-feed";
import { AppSettings } from "./settings";
import { ShareStore } from "./share";
import { MemoStore, moveSecretMemosToVault } from "./memos";
import { TaskStore } from "./tasks";
import { ProjectStore } from "./projects";
import { WebPush } from "./webpush";
import { HabitStore } from "./habits";
import { AgentProfiles } from "./agent-profiles";
import { agentUids, MemoSpool } from "./memo-spool";
import { chmodSync, readFileSync, rmSync } from "node:fs";
import { Store } from "./store";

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
setInterval(() => shares.sweep(), 3600_000);
// Hermes で顔を替えたら、開いている画面にも反映する（30 秒ごとに見る）
setInterval(() => syncAgentAvatars(config.profiles, config.hermesHome) && hub.changed(), 30_000);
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
const memoAgents = config.memoSpool ? agentUids(config.memoAgents, readFileSync("/etc/passwd", "utf8")) : new Map<number, string>();
const agentProfiles = new AgentProfiles(store.db, join(config.dataDir, "avatars"), () => hub.changed());
hub.setProfiles(agentProfiles);
const spool = new MemoSpool(memos, config.memoSpool || "/nonexistent", memoAgents, tasks, () => hub.changed(), habits, agentProfiles);
if (config.memoSpool) {
  spool.start();
  console.log(`メモの受け渡し: ${config.memoSpool}（${[...memoAgents.values()].join(", ") || "使えるユーザーなし"}）`);
}
// 番号の無いタスク（番号を付ける仕組みの前に作られたもの）に番号を付ける
const assignRefs = () => {
  if (tasks.assignRefs() > 0) hub.changed();
};
setTimeout(assignRefs, 15_000);
setInterval(assignRefs, 10 * 60_000);
const app = createApp(config, hub, store, webRoot, { shares, agentRun: (op, args, author) => spool.run(op, args, author), memos, vault, tasks, habits, webPush, projects, feed });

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
