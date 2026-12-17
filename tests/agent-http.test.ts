import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createApp } from "../src/server/app";
import { config as base } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { MemoSpool } from "../src/server/memo-spool";
import { MemoStore } from "../src/server/memos";
import { parseAgentTokens } from "../src/server/routes/agent";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const TOKENS = `aki=${sha("tok-aki")},bob=${sha("tok-bob")},bad=xyz,=${sha("x")}`;

function setup(tokens = TOKENS) {
  const config = { ...base, devNoAuth: false, agentTokens: tokens };
  const store = new Store(":memory:");
  const memos = new MemoStore(store.db);
  const tasks = new TaskStore(store.db, "TASK");
  const hub = new Hub(config, store, null);
  const spool = new MemoSpool(memos, "/nonexistent", new Map(), tasks);
  const app = createApp(config, hub, store, ".", { memos, tasks, agentRun: (op, a, who) => spool.run(op, a, who) });
  const post = (op: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(`/api/agent/${op}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers });
  return { post, memos, tasks, app };
}
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

describe("エージェントの HTTP の窓口", () => {
  test("トークンの一覧: 形の違うものは捨てる", () => {
    expect(parseAgentTokens(TOKENS).map((t) => t.name)).toEqual(["aki", "bob"]);
    expect(parseAgentTokens("")).toEqual([]);
  });

  test("トークンが無い・違うと 401、トークンの設定が空なら 404", async () => {
    const { post } = setup();
    expect((await post("task.list", {})).status).toBe(401);
    expect((await post("task.list", {}, bearer("nope"))).status).toBe(401);
    expect((await post("task.list", {}, { Authorization: "Basic abc" })).status).toBe(401);
    expect((await setup("").post("task.list", {}, bearer("tok-aki"))).status).toBe(404);
  });

  test("書き手はトークンで決まる。メモもタスクも、その名前で記録される", async () => {
    const { post, memos, tasks } = setup();
    const m = await post("create", { title: "調べもの", body: "本文" }, bearer("tok-aki"));
    expect(m.status).toBe(200);
    const memo = ((await m.json()) as { result: { id: number } }).result;
    expect(memos.history(memo.id)[0].author).toBe("aki");
    const t = await post("task.upsert", { source: "mail", key: "k1", title: "返信してよいか？" }, bearer("tok-bob"));
    expect(t.status).toBe(200);
    const task = (await t.json()) as { result: { task: { id: number } } };
    expect(tasks.events(task.result.task.id)[0].author).toBe("bob");
  });

  test("X-Inkvault-As で名乗りを足せる（名前/名乗り）。形が違えば 400。名前は偽れない", async () => {
    const { post, memos } = setup();
    const r = await post("create", { title: "a" }, { ...bearer("tok-aki"), "X-Inkvault-As": "acct" });
    const id = ((await r.json()) as { result: { id: number } }).result.id;
    expect(memos.history(id)[0].author).toBe("aki/acct");
    expect((await post("create", { title: "b" }, { ...bearer("tok-aki"), "X-Inkvault-As": "a/b c" })).status).toBe(400);
  });

  test("本文が JSON のオブジェクトでない・知らない操作", async () => {
    const { post } = setup();
    expect((await post("create", "not json", bearer("tok-aki"))).status).toBe(400);
    expect((await post("create", "[1]", bearer("tok-aki"))).status).toBe(400);
    expect((await post("nothing", {}, bearer("tok-aki"))).status).toBe(400);
  });

  test("失敗が続くと 429 になり、正しいトークンも一時的に止まる", async () => {
    const { post } = setup();
    for (let i = 0; i < 20; i++) expect((await post("task.list", {}, bearer("x"))).status).toBe(401);
    expect((await post("task.list", {}, bearer("tok-aki"))).status).toBe(429);
  });

  test("ほかの API は、トークンでは開けない（Tailscale の本人確認のまま）", async () => {
    const { app } = setup();
    expect((await app.request("/api/cards", { headers: bearer("tok-aki") })).status).toBe(403);
  });
});
