import { describe, expect, test } from "bun:test";
import { createApp } from "../src/server/app";
import { AgentTokenError, AgentTokenStore } from "../src/server/agent-tokens";
import { snippets } from "../src/web/AgentTokens";
import { config as base } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { MemoSpool } from "../src/server/memo-spool";
import { MemoStore } from "../src/server/memos";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";

function setup() {
  const config = { ...base, devNoAuth: true, agentTokens: "" };
  const store = new Store(":memory:");
  const memos = new MemoStore(store.db);
  const tasks = new TaskStore(store.db, "TASK");
  const spool = new MemoSpool(memos, "/nonexistent", new Map(), tasks);
  const app = createApp(config, new Hub(config, store, null), store, ".", { memos, tasks, agentRun: (op, a, w) => spool.run(op, a, w) });
  const api = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { "Content-Type": "application/json", ...(init.headers ?? {}) } });
  const issue = async (name: string) => (await (await api("/api/tokens", { method: "POST", body: JSON.stringify({ name }) })).json()) as { ok: boolean; id: number; token: string; name: string; error?: string };
  return { api, issue, memos, store };
}

describe("エージェントのトークンの保存", () => {
  test("発行: 本体は返すだけで、保存はハッシュだけ。一覧に本体は出ない", () => {
    const store = new Store(":memory:");
    const s = new AgentTokenStore(store.db);
    const t = s.create("claude-code");
    expect(t.token).toMatch(/^ivk_[0-9a-f]{64}$/);
    expect(JSON.stringify(s.list())).not.toContain(t.token);
    const raw = JSON.stringify(store.db.query("SELECT * FROM agent_tokens").all());
    expect(raw).not.toContain(t.token);
  });

  test("名前の形・重複・上限、失効後は名前を使い回せる", () => {
    const s = new AgentTokenStore(new Store(":memory:").db);
    expect(() => s.create("a b")).toThrow(AgentTokenError);
    expect(() => s.create("")).toThrow(AgentTokenError);
    const a = s.create("a");
    expect(() => s.create("a")).toThrow("もう使っている");
    expect(s.revoke(a.id)).toBe(true);
    expect(s.revoke(a.id)).toBe(false);
    expect(() => s.create("a")).not.toThrow();
    for (let i = 0; i < 29; i++) s.create(`n${i}`);
    expect(() => s.create("over")).toThrow("30 個まで");
  });

  test("最後に使った時刻は、1分に1回まで書く", () => {
    const s = new AgentTokenStore(new Store(":memory:").db);
    const t = s.create("a", 1000);
    s.touch(t.id, 2000);
    expect(s.list()[0].lastUsedAt).toBe(2000);
    s.touch(t.id, 30_000);
    expect(s.list()[0].lastUsedAt).toBe(2000);
    s.touch(t.id, 70_000);
    expect(s.list()[0].lastUsedAt).toBe(70_000);
  });
});

describe("設定画面からの発行・失効（API）", () => {
  test("発行したトークンで HTTP・MCP に書け、書き手はトークンの名前になる", async () => {
    const { api, issue, memos } = setup();
    expect((await api("/api/agent/create", { method: "POST", body: "{}", headers: { Authorization: "Bearer x" } })).status).toBe(404); // まだ鍵が無い: 窓口は閉じている
    const t = await issue("mica");
    expect(t.ok).toBe(true);
    const r = await api("/api/agent/create", { method: "POST", body: JSON.stringify({ title: "画面で発行した鍵" }), headers: { Authorization: `Bearer ${t.token}` } });
    expect(r.status).toBe(200);
    const id = ((await r.json()) as { result: { id: number } }).result.id;
    expect(memos.history(id)[0].author).toBe("mica");
    const m = await api("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }), headers: { Authorization: `Bearer ${t.token}` } });
    expect(m.status).toBe(200);
    const list = (await (await api("/api/tokens")).json()) as { tokens: { name: string; lastUsedAt: number | null }[] };
    expect(list.tokens.map((x) => x.name)).toEqual(["mica"]);
    expect(list.tokens[0].lastUsedAt).not.toBeNull();
    expect(JSON.stringify(list)).not.toContain(t.token);
  });

  test("失効したトークンはその場で通らなくなり、全部失効すると窓口が閉じる", async () => {
    const { api, issue } = setup();
    const a = await issue("a");
    const b = await issue("b");
    const call = (tok: string) => api("/api/agent/task.list", { method: "POST", body: "{}", headers: { Authorization: `Bearer ${tok}` } });
    expect((await call(a.token)).status).toBe(200);
    expect((await api(`/api/tokens/${a.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await call(a.token)).status).toBe(401);
    expect((await call(b.token)).status).toBe(200);
    expect((await api(`/api/tokens/${a.id}`, { method: "DELETE" })).status).toBe(404);
    await api(`/api/tokens/${b.id}`, { method: "DELETE" });
    expect((await call(b.token)).status).toBe(404);
  });

  test("不正な名前は 400。エージェントのトークンでは、トークン管理の API を開けない", async () => {
    const { api, issue } = setup();
    expect((await issue("a b")).ok).toBe(false);
    const t = await issue("agent");
    // 開発用の認証なし（devNoAuth）を切った状態で確かめる
    const config = { ...base, devNoAuth: false, agentTokens: "" };
    const store = new Store(":memory:");
    const tokens = new AgentTokenStore(store.db);
    const k = tokens.create("agent");
    const app = createApp(config, new Hub(config, store, null), store, ".", {});
    for (const [method, path] of [["GET", "/api/tokens"], ["POST", "/api/tokens"], ["DELETE", "/api/tokens/1"]] as const) {
      const r = await app.request(path, { method, headers: { Authorization: `Bearer ${k.token}` } });
      expect(r.status).toBe(403);
    }
    expect(t.ok).toBe(true);
  });
});

describe("設定画面の、設定の書き方", () => {
  test("トークンと URL が入り、JSON は読める形", () => {
    const list = snippets("https://m.tail.ts.net:8443", "claude-code", "ivk_abc");
    expect(list.every((x) => x.text.includes("ivk_abc"))).toBe(true);
    expect(list[0].text).toContain("https://m.tail.ts.net:8443/mcp");
    const json = JSON.parse(list[1].text) as { mcpServers: { inkvault: { url: string; headers: { Authorization: string } } } };
    expect(json.mcpServers.inkvault.headers.Authorization).toBe("Bearer ivk_abc");
    expect(list[2].text.split("\n")).toHaveLength(2);
  });
});
