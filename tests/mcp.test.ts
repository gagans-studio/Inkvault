import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createApp } from "../src/server/app";
import { config as base } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { AgentTokenStore } from "../src/server/agent-tokens";
import { AgentOps } from "../src/server/agent-ops";
import { MemoStore } from "../src/server/memos";
import { TOOLS } from "../src/server/routes/mcp";
import { ProjectStore } from "../src/server/projects";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function setup(withToken = true) {
  const config = { ...base, devNoAuth: false };
  const store = new Store(":memory:");
  // 画面で発行したトークンの代わりに、中身が分かっているトークンを入れる
  const tokens = new AgentTokenStore(store.db);
  if (withToken) store.db.query("INSERT INTO agent_tokens (name, hash, created_at) VALUES (?, ?, ?)").run("aki", sha("tok-aki"), Date.now());
  void tokens;
  const memos = new MemoStore(store.db);
  const tasks = new TaskStore(store.db, "TASK");
  const ops = new AgentOps(memos, tasks);
  const app = createApp(config, new Hub(config, store, null), store, ".", { memos, tasks, agentRun: (op, a, w) => ops.run(op, a, w) });
  const rpc = (body: unknown, headers: Record<string, string> = { Authorization: "Bearer tok-aki" }) =>
    app.request("/mcp", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", ...headers } });
  const call = async (name: string, args: unknown, headers?: Record<string, string>) => {
    const r = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, headers);
    return (await r.json()) as { result?: { content: { text: string }[]; isError: boolean }; error?: { message: string } };
  };
  return { rpc, call, memos, tasks, app };
}

describe("MCP の窓口", () => {
  test("initialize: 版は相手に合わせ、tools を名乗る", async () => {
    const { rpc } = setup();
    const r = (await (await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } } })).json()) as { result: { protocolVersion: string; capabilities: { tools: object }; serverInfo: { name: string } } };
    expect(r.result.protocolVersion).toBe("2024-11-05");
    expect(r.result.capabilities.tools).toBeDefined();
    expect(r.result.serverInfo.name).toBe("inkvault");
    const unknown = (await (await rpc({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } })).json()) as { result: { protocolVersion: string } };
    expect(unknown.result.protocolVersion).toBe("2025-03-26");
  });

  test("通知（id なし）には本文なしの 202。ping・知らないメソッド", async () => {
    const { rpc } = setup();
    const n = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(n.status).toBe(202);
    expect(await n.text()).toBe("");
    expect(((await (await rpc({ jsonrpc: "2.0", id: 3, method: "ping" })).json()) as { result: object }).result).toEqual({});
    expect(((await (await rpc({ jsonrpc: "2.0", id: 4, method: "nope" })).json()) as { error: { code: number } }).error.code).toBe(-32601);
  });

  test("tools/list: 名前は重複せず、どのツールも op と入力の形を持つ", async () => {
    const { rpc } = setup();
    const r = (await (await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json()) as { result: { tools: { name: string; inputSchema: { type: string } }[] } };
    const names = r.result.tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(TOOLS.map((t) => t.name));
    expect(names).toContain("task_add");
    expect(r.result.tools.every((t) => t.inputSchema.type === "object")).toBe(true);
  });

  test("tools/call: タスクとメモを書くと、トークンの名前が書き手になる。名乗りも足せる", async () => {
    const { call, memos, tasks } = setup();
    const t = await call("task_add", { source: "mail", key: "k1", title: "返信してよいか？" });
    expect(t.result?.isError).toBe(false);
    const made = JSON.parse(t.result!.content[0].text) as { task: { id: number } };
    expect(tasks.events(made.task.id)[0].author).toBe("aki");
    const m = await call("memo_create", { title: "調べもの", body: "本文" }, { Authorization: "Bearer tok-aki", "X-Inkvault-As": "acct" });
    const memo = JSON.parse(m.result!.content[0].text) as { id: number };
    expect(memos.history(memo.id)[0].author).toBe("aki/acct");
    const list = await call("task_list", { source: "mail" });
    expect(JSON.parse(list.result!.content[0].text)).toHaveLength(1);
  });

  test("project_list: 画面の設定（ProjectStore.all）と同じ名前を、名前順で返す。q で絞れる。task_add に渡しても新しいプロジェクトは増えない", async () => {
    const store = new Store(":memory:");
    const memos = new MemoStore(store.db);
    const tasks = new TaskStore(store.db, "TASK");
    const projects = new ProjectStore(store.db, memos, tasks);
    void new AgentTokenStore(store.db);
    store.db.query("INSERT INTO agent_tokens (name, hash, created_at) VALUES (?, ?, ?)").run("aki", sha("tok-aki"), Date.now());
    for (const n of ["仕事/B社", "プライベート", "仕事/A社"]) projects.create({ name: n });
    const ops = new AgentOps(memos, tasks, () => {}, null, null, projects);
    const config = { ...base, devNoAuth: false };
    const app = createApp(config, new Hub(config, store, null), store, ".", { memos, tasks, projects, agentRun: (op, a, w) => ops.run(op, a, w) });
    const call = async (name: string, args: unknown) => {
      const r = await app.request("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }), headers: { "Content-Type": "application/json", Authorization: "Bearer tok-aki" } });
      const j = (await r.json()) as { result: { content: { text: string }[]; isError: boolean } };
      return JSON.parse(j.result.content[0].text) as { name: string }[];
    };
    const all = await call("project_list", {});
    expect(all.map((p) => p.name)).toEqual(projects.all().map((p) => p.name));
    expect(all.map((p) => p.name)).toEqual(["プライベート", "仕事/A社", "仕事/B社"].sort());
    expect((await call("project_list", { q: "a社" })).map((p) => p.name)).toEqual(["仕事/A社"]);
    await call("task_add", { source: "mail", key: "p1", title: "t", project: all[0].name });
    expect((await call("project_list", {})).length).toBe(3);
  });

  test("道具の失敗は isError で返す。知らないツール・arguments の形はプロトコルの失敗", async () => {
    const { call } = setup();
    const bad = await call("memo_get", { id: 9999 });
    expect(bad.result?.isError).toBe(true);
    expect(bad.result?.content[0].text).toContain("無い");
    expect((await call("nothing", {})).error?.message).toContain("知らないツール");
    expect((await call("task_list", [1])).error?.message).toContain("オブジェクト");
  });

  test("トークンが無い・違うと 401（案内つき）、設定が空でも 401、失敗が続くと 429。GET は 405", async () => {
    const { rpc, app } = setup();
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, {})).status).toBe(401);
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, { Authorization: "Bearer x" })).status).toBe(401);
    expect((await setup(false).rpc({ jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401); // 鍵がまだ無くても、OAuth の案内をたどれるように 401
    expect((await app.request("/mcp")).status).toBe(405);
    for (let i = 0; i < 20; i++) await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, { Authorization: "Bearer x" });
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(429);
  });

  test("壊れた JSON・JSON-RPC でない本文は 400", async () => {
    const { app } = setup();
    const post = (body: string) => app.request("/mcp", { method: "POST", body, headers: { Authorization: "Bearer tok-aki" } });
    expect((await post("{")).status).toBe(400);
    expect((await post(JSON.stringify({ id: 1, method: "ping" }))).status).toBe(400);
    expect((await post("[]")).status).toBe(400);
  });

});
