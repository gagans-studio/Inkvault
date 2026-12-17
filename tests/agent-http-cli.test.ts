import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createApp } from "../src/server/app";
import { config as base } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { MemoSpool } from "../src/server/memo-spool";
import { MemoStore } from "../src/server/memos";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";

const dir = join(import.meta.dir, "../deploy/memo-spool");
const config = { ...base, devNoAuth: false, agentTokens: `aki=${createHash("sha256").update("tok-aki").digest("hex")}` };
const store = new Store(":memory:");
const memos = new MemoStore(store.db);
const tasks = new TaskStore(store.db, "TASK");
const spool = new MemoSpool(memos, "/nonexistent", new Map(), tasks);
const app = createApp(config, new Hub(config, store, null), store, ".", { memos, tasks, agentRun: (op, a, w) => spool.run(op, a, w) });
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch });
afterAll(() => server.stop(true));

const run = async (cli: string, args: string[], token = "tok-aki") => {
  const p = Bun.spawn(["python3", "-I", join(dir, cli), ...args], {
    env: { PATH: process.env.PATH ?? "", INKVAULT_URL: `http://127.0.0.1:${server.port}`, INKVAULT_TOKEN: token, INKVAULT_MEMO_TIMEOUT: "5" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
};

describe("inkvault-task / inkvault-memo を HTTP で使う", () => {
  test("タスクを登録すると、トークンの名前が書き手になる。同じ元は1件にまとまる", async () => {
    const a = await run("inkvault-task", ["add", "--source", "mail", "--key", "k9", "--title", "返信してよいか？"]);
    expect(a.code).toBe(0);
    await run("inkvault-task", ["add", "--source", "mail", "--key", "k9", "--title", "返信してよいか？"]);
    const list = tasks.list({ source: "mail" });
    expect(list.length).toBe(1);
    expect(tasks.events(list[0].id)[0].author).toBe("aki");
  });

  test("メモを作る。トークンが違うと失敗して終了コードが 0 でない", async () => {
    const ok = await run("inkvault-memo", ["new", "--title", "HTTP から", "本文"]);
    expect(ok.code).toBe(0);
    expect(memos.list({ limit: 10 }).memos.some((m) => m.title === "HTTP から")).toBe(true);
    const ng = await run("inkvault-memo", ["new", "--title", "x", "本文"], "wrong");
    expect(ng.code).not.toBe(0);
    expect(ng.err).toContain("トークンが違う");
  });
});
