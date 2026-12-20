import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createApp } from "../src/server/app";
import { config as base } from "../src/server/config";
import { CronReportError, CronReportStore } from "../src/server/cron-reports";
import { Hub } from "../src/server/hub";
import { MemoSpool } from "../src/server/memo-spool";
import { MemoStore } from "../src/server/memos";
import { Store } from "../src/server/store";

const store = new Store(":memory:");
const reports = new CronReportStore(store.db);

describe("CronReportStore", () => {
  test("投稿は未読。silent は最初から既読で未読に数えない", () => {
    const a = reports.add({ job: "朝の運用レポート", body: "# 異常なし\n詳細", status: "ok" }, "ops", 1000);
    expect(a.title).toBe("異常なし");
    expect(a.readAt).toBeNull();
    const s = reports.add({ job: "朝の運用レポート", body: "", status: "silent" }, "ops", 2000);
    expect(s.readAt).toBe(2000);
    expect(reports.unreadCount()).toBe(1);
  });
  test("不正な入力は 400。知らない状態は ok になる", () => {
    expect(() => reports.add({ job: "", body: "x" }, "ops")).toThrow(CronReportError);
    expect(() => reports.add({ job: "a", body: "x".repeat(200_001) }, "ops")).toThrow(CronReportError);
    expect(reports.add({ job: "j2", body: "b", status: "weird" }, "ops").status).toBe("ok");
  });
  test("ジョブごとの様子と既読", () => {
    reports.add({ job: "週次監査", body: "要確認", status: "warn" }, "audit", 3000);
    const j = reports.jobs().find((x) => x.job === "週次監査")!;
    expect(j.alerts).toBe(1);
    expect(j.unread).toBe(1);
    expect(reports.markAllRead("週次監査", 4000)).toBe(1);
    expect(reports.jobs().find((x) => x.job === "週次監査")!.unread).toBe(0);
    expect(() => reports.get(99999)).toThrow(CronReportError);
  });
  test("一覧は新しい順で、未読だけに絞れる", () => {
    const all = reports.list({ limit: 200 });
    for (let i = 1; i < all.length; i++) expect(all[i - 1].runAt).toBeGreaterThanOrEqual(all[i].runAt);
    expect(reports.list({ unread: true }).every((r) => r.readAt === null)).toBe(true);
  });
});

describe("定期報告の窓口と画面の口", () => {
  const dir = join(import.meta.dir, "../deploy/memo-spool");
  const config = { ...base, devNoAuth: false, agentTokens: `ops=${createHash("sha256").update("tok-ops").digest("hex")}` };
  const st = new Store(":memory:");
  const cr = new CronReportStore(st.db);
  const spool = new MemoSpool(new MemoStore(st.db), "/nonexistent", new Map(), null, () => {}, null, cr);
  const app = createApp(config, new Hub(config, st, null), st, ".", { cronReports: cr, agentRun: (op, a, w) => spool.run(op, a, w) });
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch });
  afterAll(() => server.stop(true));

  const run = async (args: string[], token = "tok-ops") => {
    const p = Bun.spawn(["python3", "-I", join(dir, "inkvault-report"), ...args], {
      env: { PATH: process.env.PATH ?? "", INKVAULT_URL: `http://127.0.0.1:${server.port}`, INKVAULT_TOKEN: token, INKVAULT_MEMO_TIMEOUT: "5" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { out, err, code };
  };

  test("CLI で投稿すると、トークンの名前が書き手になる", async () => {
    const r = await run(["add", "--job", "朝の運用レポート", "--status", "warn", "本文です"]);
    expect(r.code).toBe(0);
    expect(cr.list()[0].author).toBe("ops");
    expect((await run(["add", "--job", "x", "b"], "bad")).code).not.toBe(0);
    const l = await run(["--json", "list", "--unread"]);
    expect(JSON.parse(l.out)[0].job).toBe("朝の運用レポート");
  });

  test("エージェントのトークンでは既読にできない（画面の口は本人確認の内側）", async () => {
    const id = cr.list()[0].id;
    const res = await app.request(`/api/watch/${id}/read`, { method: "POST", headers: { Authorization: "Bearer tok-ops" } });
    expect(res.status).not.toBe(200);
    expect(cr.get(id).readAt).toBeNull();
  });
});

describe("画面の口（本人確認なしの開発モード）", () => {
  const config = { ...base, devNoAuth: true };
  const st = new Store(":memory:");
  const cr = new CronReportStore(st.db);
  const app = createApp(config, new Hub(config, st, null), st, ".", { cronReports: cr });
  test("一覧・既読・未読バッジ", async () => {
    const r = cr.add({ job: "j", body: "b", status: "fail" }, "ops");
    const list = (await (await app.request("/api/watch?unread=1")).json()) as { reports: unknown[]; unread: number; jobs: unknown[] };
    expect(list.reports.length).toBe(1);
    expect(list.unread).toBe(1);
    expect(((await (await app.request("/api/badges")).json()) as { watch: number }).watch).toBe(1);
    expect((await app.request(`/api/watch/${r.id}/read`, { method: "POST" })).status).toBe(200);
    expect(((await (await app.request("/api/badges")).json()) as { watch: number }).watch).toBe(0);
    expect((await app.request("/api/watch/9999")).status).toBe(404);
  });
});
