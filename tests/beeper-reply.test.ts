import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { AgentOps } from "../src/server/agent-ops";
import { AgentTokenStore } from "../src/server/agent-tokens";
import { createApp } from "../src/server/app";
import { BeeperClient, beeperChatOf } from "../src/server/beeper";
import { tailscaleEnv } from "../src/server/auth";
import { config as base } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { MemoStore } from "../src/server/memos";
import { ReplyDrafts } from "../src/server/replies";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";
import { shortTime } from "../src/web/reply-view";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** 偽のコマンド。呼ばれた引数と標準入力を記録する（本物の Beeper には何も送らない） */
function fakeBeeper() {
  const calls: { args: string[]; stdin: string }[] = [];
  let fail: string | null = null;
  const client = new BeeperClient(["fake"], async (args, stdin) => {
    calls.push({ args, stdin });
    if (fail) return { code: 1, out: "", err: fail };
    if (args[0] === "messages") return { code: 0, out: JSON.stringify({ chat: "!x:beeper.local", title: "R.Sasaki", messages: [{ id: "1", sender: "R.Sasaki", mine: false, text: "こんにちは", at: "2026-12-29T01:00:00Z", type: "TEXT" }] }), err: "" };
    return { code: 0, out: JSON.stringify({ chat: "!x:beeper.local", title: "R.Sasaki" }), err: "" };
  });
  return { client, calls, failWith: (m: string | null) => (fail = m) };
}

const ME = { "Tailscale-User-Login": "owner@example.com" };
const PHONE = { "X-Forwarded-For": "100.64.0.9" };
const VPS = { "X-Forwarded-For": "100.64.0.1" };

function setup() {
  const config = { ...base, devNoAuth: false, allowedLogins: ["owner@example.com"], tailscaleSelfIps: ["100.64.0.1"] };
  const store = new Store(":memory:");
  new AgentTokenStore(store.db);
  store.db.query("INSERT INTO agent_tokens (name, hash, created_at) VALUES (?, ?, ?)").run("aki", sha("tok-aki"), Date.now());
  const memos = new MemoStore(store.db);
  const tasks = new TaskStore(store.db, "TASK");
  const replies = new ReplyDrafts(store.db);
  const fb = fakeBeeper();
  const ops = new AgentOps(memos, tasks, () => {}, null, null, replies);
  const app = createApp(config, new Hub(config, store, null), store, ".", { memos, tasks, replies, beeper: fb.client, agentRun: (op, a, w) => ops.run(op, a, w) });
  const req = (path: string, init: RequestInit = {}, headers: Record<string, string> = { ...PHONE, ...ME }, env: object | undefined = tailscaleEnv()) =>
    app.request(path, { ...init, headers: { "Content-Type": "application/json", ...headers, ...(init.headers as object) } }, env);
  const post = (path: string, body: unknown, headers?: Record<string, string>, env?: object) => req(path, { method: "POST", body: JSON.stringify(body) }, headers, env);
  const mcp = async (name: string, args: unknown) => {
    const r = await app.request("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }), headers: { "Content-Type": "application/json", Authorization: "Bearer tok-aki" } });
    return (await r.json()) as { result?: { content: { text: string }[]; isError: boolean } };
  };
  const beeperTask = (key = "120:24379", source = "beeper") => tasks.upsert({ source, key, title: "返信するか？", body: "" }, "hermes/default").task;
  return { app, tasks, replies, fb, req, post, mcp, beeperTask };
}

describe("返信先の決め方", () => {
  test("見回りが付ける形（<チャット ID>:<メッセージ ID>、beeper: 付きも）だけ決める", () => {
    expect(beeperChatOf({ source: "beeper", sourceKey: "120:24379" })).toBe("120");
    expect(beeperChatOf({ source: "beeper", sourceKey: "beeper:327:16101" })).toBe("327");
  });
  test("複数のチャットにまたがる・形が違う・beeper でないものは決めない（推測で送らない）", () => {
    expect(beeperChatOf({ source: "beeper", sourceKey: "multi:遊学生:12月日程" })).toBeNull();
    expect(beeperChatOf({ source: "beeper", sourceKey: "120" })).toBeNull();
    expect(beeperChatOf({ source: "beeper", sourceKey: "120:abc" })).toBeNull();
    expect(beeperChatOf({ source: "beeper", sourceKey: null })).toBeNull();
    expect(beeperChatOf({ source: "mail", sourceKey: "120:24379" })).toBeNull();
  });
});

describe("返信欄の API", () => {
  test("読む: やり取りと下書きを返す", async () => {
    const { req, beeperTask, fb } = setup();
    const t = beeperTask();
    const v = (await (await req(`/api/apptasks/${t.id}/reply`)).json()) as { enabled: boolean; chat: string; messages: { text: string }[]; draft: unknown };
    expect(v).toMatchObject({ enabled: true, chat: "120", draft: null });
    expect(v.messages[0].text).toBe("こんにちは");
    expect(fb.calls[0].args).toEqual(["messages", "120", "30"]);
  });

  test("返信できないタスクは enabled: false（理由つき）。コマンドは呼ばない", async () => {
    const { req, beeperTask, fb } = setup();
    const multi = (await (await req(`/api/apptasks/${beeperTask("multi:a:b").id}/reply`)).json()) as { enabled: boolean; reason: string };
    expect(multi.enabled).toBe(false);
    expect(multi.reason).toContain("決められない");
    const mail = (await (await req(`/api/apptasks/${beeperTask("120:1", "mail").id}/reply`)).json()) as { enabled: boolean };
    expect(mail.enabled).toBe(false);
    expect(fb.calls).toEqual([]);
  });

  test("やり取りが読めなくても下書きと送信は使える（error を返す）", async () => {
    const { req, beeperTask, fb } = setup();
    fb.failWith("beeper 失敗");
    const v = (await (await req(`/api/apptasks/${beeperTask().id}/reply`)).json()) as { enabled: boolean; messages: unknown[]; error: string };
    expect(v).toMatchObject({ enabled: true, messages: [] });
    expect(v.error).toContain("beeper 失敗");
  });

  test("送る: 押した文をそのまま送り、記録に残し、下書きを消す。done なら完了にする", async () => {
    const { post, beeperTask, fb, replies, tasks } = setup();
    const t = beeperTask();
    replies.set(t.id, "古い案", "hermes/default");
    const r = await post(`/api/apptasks/${t.id}/reply`, { text: "  承知しました！\n以上  ", done: true });
    expect(r.status).toBe(200);
    expect(fb.calls.at(-1)).toEqual({ args: ["send", "120"], stdin: "承知しました！\n以上" });
    expect(replies.get(t.id)).toBeNull();
    expect(tasks.get(t.id)!.status).toBe("done");
    expect(tasks.events(t.id).some((e) => e.kind === "comment" && e.text.includes("承知しました！"))).toBe(true);
  });

  test("done を付けなければ完了にしない", async () => {
    const { post, beeperTask, tasks } = setup();
    const t = beeperTask();
    await post(`/api/apptasks/${t.id}/reply`, { text: "はい" });
    expect(tasks.get(t.id)!.status).toBe("todo");
  });

  test("送れなかったら、下書きも状態もそのまま（失敗を返す）", async () => {
    const { post, beeperTask, fb, replies, tasks } = setup();
    const t = beeperTask();
    replies.set(t.id, "案", "app");
    fb.failWith("読み取り専用");
    const r = await post(`/api/apptasks/${t.id}/reply`, { text: "はい", done: true });
    expect(r.status).toBe(502);
    expect(replies.get(t.id)?.text).toBe("案");
    expect(tasks.get(t.id)!.status).toBe("todo");
    expect(tasks.events(t.id).some((e) => e.text.includes("返信を送った"))).toBe(false);
  });

  test("空・長すぎる・返信先が決まらないものは送らない", async () => {
    const { post, beeperTask, fb } = setup();
    const t = beeperTask();
    expect((await post(`/api/apptasks/${t.id}/reply`, { text: "  " })).status).toBe(400);
    expect((await post(`/api/apptasks/${t.id}/reply`, { text: "あ".repeat(4001) })).status).toBe(400);
    expect((await post(`/api/apptasks/${beeperTask("multi:a:b").id}/reply`, { text: "はい" })).status).toBe(404);
    expect(fb.calls).toEqual([]);
  });

  test("1分に10回を超えると止める", async () => {
    const { post, beeperTask, fb } = setup();
    const t = beeperTask();
    for (let i = 0; i < 10; i++) expect((await post(`/api/apptasks/${t.id}/reply`, { text: `n${i}` })).status).toBe(200);
    expect((await post(`/api/apptasks/${t.id}/reply`, { text: "11回目" })).status).toBe(429);
    expect(fb.calls.filter((c) => c.args[0] === "send").length).toBe(10);
  });

  test("書きかけを預ける（app の名前で残る。空なら消える）", async () => {
    const { req, beeperTask, replies } = setup();
    const t = beeperTask();
    const put = (text: string) => req(`/api/apptasks/${t.id}/reply-draft`, { method: "PUT", body: JSON.stringify({ text }) });
    expect((await put("書きかけ")).status).toBe(200);
    expect(replies.get(t.id)).toMatchObject({ text: "書きかけ", author: "app" });
    await put("");
    expect(replies.get(t.id)).toBeNull();
  });
});

describe("送る道は、VPS の外の端末（Tailscale の本人）だけ", () => {
  test("VPS 自身・入口を通らない（127.0.0.1）・別人は、読むのも送るのも 403。コマンドは呼ばれない", async () => {
    const { req, post, beeperTask, fb, replies } = setup();
    const t = beeperTask();
    const send = { text: "なりすまし" };
    // VPS 自身から tailnet 越し（エージェントが VPS のブラウザで開いた場合）
    expect((await post(`/api/apptasks/${t.id}/reply`, send, { ...ME, ...VPS })).status).toBe(403);
    expect((await req(`/api/apptasks/${t.id}/reply`, {}, { ...ME, ...VPS })).status).toBe(403);
    // 127.0.0.1 の TCP にヘッダーを付けても通らない
    expect((await post(`/api/apptasks/${t.id}/reply`, send, { ...ME, ...PHONE }, {})).status).toBe(403);
    // 別のログイン
    expect((await post(`/api/apptasks/${t.id}/reply`, send, { ...PHONE, "Tailscale-User-Login": "x@example.com" })).status).toBe(403);
    expect((await req(`/api/apptasks/${t.id}/reply-draft`, { method: "PUT", body: JSON.stringify({ text: "x" }) }, { ...ME, ...VPS })).status).toBe(403);
    expect(fb.calls).toEqual([]);
    expect(replies.get(t.id)).toBeNull();
  });

  test("エージェントのトークンでは、送る・下書きを直す API を叩けない（MCP の外）", async () => {
    const { app, beeperTask, fb } = setup();
    const t = beeperTask();
    const h = { "Content-Type": "application/json", Authorization: "Bearer tok-aki" };
    expect((await app.request(`/api/apptasks/${t.id}/reply`, { method: "POST", headers: h, body: JSON.stringify({ text: "x" }) })).status).toBe(403);
    expect(fb.calls).toEqual([]);
  });

  test("MCP のツールに、送るものは無い（reply_draft だけ）", async () => {
    const { TOOLS } = await import("../src/server/routes/mcp");
    const names = TOOLS.map((t) => t.name);
    expect(names).toContain("reply_draft");
    expect(names.filter((n) => /send|reply/i.test(n))).toEqual(["reply_draft"]);
  });
});

describe("エージェントの返信案（MCP reply_draft）", () => {
  test("入力欄に入る。送られない。書き手が残り、未読になる", async () => {
    const { mcp, beeperTask, replies, fb, tasks } = setup();
    const t = beeperTask();
    tasks.markRead(t.id);
    const r = await mcp("reply_draft", { id: t.id, text: "承知しました。1/10で大丈夫です" });
    expect(r.result?.isError).toBe(false);
    expect(replies.get(t.id)).toMatchObject({ text: "承知しました。1/10で大丈夫です", author: "aki" });
    expect(fb.calls).toEqual([]);
    expect(tasks.get(t.id)!.unread).toBe(true);
  });

  test("番号（TASK-n）でも指せる。新しい案は前の案を置き換え、空にすると取り下げる", async () => {
    const { mcp, beeperTask, replies } = setup();
    const t = beeperTask();
    await mcp("reply_draft", { id: t.ref, text: "案1" });
    await mcp("reply_draft", { id: t.ref, text: "案2" });
    expect(replies.get(t.id)?.text).toBe("案2");
    await mcp("reply_draft", { id: t.ref, text: "" });
    expect(replies.get(t.id)).toBeNull();
  });

  test("返信先が決まらないタスク・長すぎる案は断る", async () => {
    const { mcp, beeperTask, replies } = setup();
    const multi = await mcp("reply_draft", { id: beeperTask("multi:a:b").id, text: "案" });
    expect(multi.result?.isError).toBe(true);
    const t = beeperTask();
    const long = await mcp("reply_draft", { id: t.id, text: "あ".repeat(4001) });
    expect(long.result?.isError).toBe(true);
    expect(replies.get(t.id)).toBeNull();
  });
});

describe("時刻の短い表示", () => {
  test("今日は時刻、それ以外は月/日 時刻", () => {
    const now = new Date(2026, 11, 29, 12, 0);
    expect(shortTime(new Date(2026, 11, 29, 9, 5).toISOString(), now)).toBe("9:05");
    expect(shortTime(new Date(2026, 11, 28, 23, 30).toISOString(), now)).toBe("12/28 23:30");
    expect(shortTime("x", now)).toBe("");
  });
});
