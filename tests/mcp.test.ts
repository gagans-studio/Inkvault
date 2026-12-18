import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createApp } from "../src/server/app";
import { config as base } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { MemoSpool } from "../src/server/memo-spool";
import { MemoStore } from "../src/server/memos";
import { TOOLS } from "../src/server/routes/mcp";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function setup(tokens = `aki=${sha("tok-aki")}`) {
  const config = { ...base, devNoAuth: false, agentTokens: tokens };
  const store = new Store(":memory:");
  const memos = new MemoStore(store.db);
  const tasks = new TaskStore(store.db, "TASK");
  const spool = new MemoSpool(memos, "/nonexistent", new Map(), tasks);
  const app = createApp(config, new Hub(config, store, null), store, ".", { memos, tasks, agentRun: (op, a, w) => spool.run(op, a, w) });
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
    expect((await setup("").rpc({ jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401); // 鍵がまだ無くても、OAuth の案内をたどれるように 401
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

  test("HTTP の窓口と失敗の数を共有する", async () => {
    const { rpc, app } = setup();
    for (let i = 0; i < 20; i++) await app.request("/api/agent/task.list", { method: "POST", body: "{}", headers: { Authorization: "Bearer x" } });
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(429);
  });
});
