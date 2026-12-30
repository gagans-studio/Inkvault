import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { AgentOps } from "../src/server/agent-ops";
import { AgentTokenStore } from "../src/server/agent-tokens";
import { createApp } from "../src/server/app";
import { tailscaleEnv } from "../src/server/auth";
import { config as base } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { MailClient, mailTargetOf } from "../src/server/mail";
import { beeperChatOf } from "../src/server/beeper";
import { chatRefLabel, normalizeChatRef, parseChatRef } from "../src/shared/chat-ref";
import { friendlyError, retryDelay } from "../src/web/auto-retry";
import { MemoStore } from "../src/server/memos";
import { ReplyDrafts } from "../src/server/replies";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** 偽のコマンド。呼ばれた引数と標準入力を記録する（本物のメールには何も送らない） */
function fakeMail() {
  const calls: { args: string[]; stdin: string }[] = [];
  let fail: string | null = null;
  const client = new MailClient(["fake"], async (args, stdin) => {
    calls.push({ args, stdin: typeof stdin === "string" ? stdin : new TextDecoder().decode(stdin.slice(0, stdin.indexOf(10))) + "\n<files>" });
    if (fail) return { code: 1, out: "", err: fail };
    if (args[0] === "show") return { code: 0, out: JSON.stringify({ account: args[1], id: args[2], subject: "請求書の件", from: "田中 <t@example.jp>", to: "me@example.com", date: "Tue, 29 Dec 2026 04:13:13 +0000", text: "お世話になっております。\n<b>確認</b>お願いします" }), err: "" };
    return { code: 0, out: JSON.stringify({ account: args[1], id: args[2], from: "me@example.com" }), err: "" };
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
  const fm = fakeMail();
  const ops = new AgentOps(memos, tasks, () => {}, null, null, null, replies);
  const app = createApp(config, new Hub(config, store, null), store, ".", { memos, tasks, replies, mail: fm.client, agentRun: (op, a, w) => ops.run(op, a, w) });
  const req = (path: string, init: RequestInit = {}, headers: Record<string, string> = { ...PHONE, ...ME }) =>
    app.request(path, { ...init, headers: { "Content-Type": "application/json", ...headers, ...(init.headers as object) } }, tailscaleEnv());
  const post = (path: string, body: unknown, headers?: Record<string, string>) => req(path, { method: "POST", body: JSON.stringify(body) }, headers);
  const mcp = async (name: string, args: unknown) => {
    const r = await app.request("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }), headers: { "Content-Type": "application/json", Authorization: "Bearer tok-aki" } });
    return (await r.json()) as { result?: { content: { text: string }[]; isError: boolean } };
  };
  const mailTask = (key = "personal:11045", source = "mail") => tasks.upsert({ source, key, title: "請求書の件", body: "" }, "hermes/default").task;
  return { tasks, replies, fm, req, post, mcp, mailTask };
}


describe("chat の宛先の形（chat-ref）", () => {
  test("Beeper と メール の形だけ読み、保存の形（beeper: / mail: 付き）に揃える", () => {
    expect(parseChatRef("120")).toEqual({ kind: "beeper", chat: "120" });
    expect(parseChatRef("beeper:120:24379")).toEqual({ kind: "beeper", chat: "120" });
    expect(parseChatRef("personal:11045")).toEqual({ kind: "mail", account: "personal", id: "11045" });
    expect(normalizeChatRef("120:24379")).toBe("beeper:120:24379");
    expect(normalizeChatRef(" 120 ")).toBe("beeper:120");
    expect(normalizeChatRef("personal:11045")).toBe("mail:personal:11045");
    expect(normalizeChatRef("mail:gagans:7")).toBe("mail:gagans:7");
    expect(chatRefLabel("beeper:120")).toContain("120");
    expect(chatRefLabel(null)).toBe("なし");
  });
  test("形が違うものは決めない（推測しない）", () => {
    for (const k of ["", "abc", "18c5a1b2c3d4e5f6", "Per:1", "a:b", "120:abc", "1:2:3", "mail:x"]) expect(parseChatRef(k)).toBeNull();
  });
  test("chat_ref があれば、元（source）に関係なくそちらで返信先を決める", () => {
    expect(beeperChatOf({ source: "app", sourceKey: null, chatRef: "beeper:120:24379" })).toBe("120");
    expect(mailTargetOf({ source: "app", sourceKey: null, chatRef: "mail:personal:11045" })).toEqual({ account: "personal", id: "11045" });
    // 種類が違えば、元の形には戻らず決まらない
    expect(beeperChatOf({ source: "beeper", sourceKey: "120:1", chatRef: "mail:personal:1" })).toBeNull();
    expect(mailTargetOf({ source: "app", sourceKey: null, chatRef: "beeper:120" })).toBeNull();
    // chat_ref が無ければ、これまでどおり
    expect(beeperChatOf({ source: "beeper", sourceKey: "120:24379", chatRef: null })).toBe("120");
  });
});

describe("あとから chat カードを付ける", () => {
  const appTask = (tasks: TaskStore) => tasks.upsert({ source: "app", key: "x1", title: "WhatsApp確認", body: "" }, "hermes/default").task;

  test("元が app のタスクに付けると、元は変わらず、返信欄が出る", async () => {
    const { tasks, req, fm } = setup();
    const t = appTask(tasks);
    const before = (await (await req(`/api/apptasks/${t.id}/reply`)).json()) as { enabled: boolean };
    expect(before.enabled).toBe(false);
    const r = await req(`/api/apptasks/${t.id}`, { method: "PATCH", body: JSON.stringify({ chatRef: "personal:11045" }) });
    expect(r.status).toBe(200);
    const got = tasks.get(t.id)!;
    expect(got.chatRef).toBe("mail:personal:11045");
    expect(got.source).toBe("app");
    expect(got.sourceKey).toBe(t.sourceKey);
    const v = (await (await req(`/api/apptasks/${t.id}/reply`)).json()) as { enabled: boolean; network: string };
    expect(v.enabled).toBe(true);
    expect(v.network).toBe("メール（personal）");
    expect(fm.calls.at(-1)?.args).toEqual(["show", "personal", "11045"]);
    expect(tasks.events(t.id).some((e) => e.text.includes("chat →"))).toBe(true);
  });

  test("付けたメールへ、画面から送れる（送った相手は付けた宛先）", async () => {
    const { tasks, post, fm } = setup();
    const t = appTask(tasks);
    tasks.update(t.id, { chatRef: "gagans:77" }, "owner");
    const r = await post(`/api/apptasks/${t.id}/reply`, { text: "了解です" });
    expect(r.status).toBe(200);
    expect(fm.calls.at(-1)).toEqual({ args: ["send", "gagans", "77"], stdin: "了解です" });
  });

  test("形が違えば 400。外す（null か空）と元の決め方に戻る", async () => {
    const { tasks, req } = setup();
    const t = appTask(tasks);
    expect((await req(`/api/apptasks/${t.id}`, { method: "PATCH", body: JSON.stringify({ chatRef: "でたらめ" }) })).status).toBe(400);
    expect(tasks.get(t.id)?.chatRef ?? null).toBeNull();
    tasks.update(t.id, { chatRef: "120:24379" }, "owner");
    expect(tasks.get(t.id)?.chatRef).toBe("beeper:120:24379");
    expect((await req(`/api/apptasks/${t.id}`, { method: "PATCH", body: JSON.stringify({ chatRef: null }) })).status).toBe(200);
    expect(tasks.get(t.id)?.chatRef ?? null).toBeNull();
  });

  test("他の項目だけの更新では、chat_ref は変わらない", () => {
    const { tasks } = setup();
    const t = appTask(tasks);
    tasks.update(t.id, { chatRef: "120" }, "owner");
    tasks.update(t.id, { title: "題を変えた" }, "owner");
    expect(tasks.get(t.id)?.chatRef).toBe("beeper:120");
  });

  test("MCP chat_attach で付けられる（送る道は増えない）。形が違えば断る", async () => {
    const { tasks, mcp } = setup();
    const t = appTask(tasks);
    const ok = await mcp("chat_attach", { id: t.id, ref: "120:24379" });
    expect(ok.result?.isError).toBeFalsy();
    expect(tasks.get(t.id)?.chatRef).toBe("beeper:120:24379");
    const bad = await mcp("chat_attach", { id: t.id, ref: "zzz" });
    expect(bad.result?.isError).toBe(true);
    const off = await mcp("chat_attach", { id: t.id, ref: null });
    expect(off.result?.isError).toBeFalsy();
    expect(tasks.get(t.id)?.chatRef ?? null).toBeNull();
  });

  test("付けたチャットは、Beeper の取り込みが同じチャットのタスクを増やさない", () => {
    const { tasks } = setup();
    const t = appTask(tasks);
    expect(tasks.hasOpenByChatRef("120")).toBe(false);
    tasks.update(t.id, { chatRef: "120:24379" }, "owner");
    expect(tasks.hasOpenByChatRef("120")).toBe(true);
    expect(tasks.hasOpenByChatRef("12")).toBe(false);
    tasks.update(t.id, { status: "done" }, "owner");
    expect(tasks.hasOpenByChatRef("120")).toBe(false);
  });
});

describe("読み込み失敗の自動の読み直し", () => {
  test("最初は短く、失敗するたびに長くなり、上限で止まる", () => {
    const d = [0, 1, 2, 3, 4, 5, 6, 50].map(retryDelay);
    expect(d[0]).toBe(3);
    for (let i = 1; i < 6; i++) expect(d[i]).toBeGreaterThan(d[i - 1]);
    expect(d[5]).toBe(60);
    expect(d[6]).toBe(60);
    expect(d[7]).toBe(60);
  });
  test("HTTP 502 などは、何が起きているか分かる文にする", () => {
    expect(friendlyError("HTTP 502").title).toContain("サーバー");
    expect(friendlyError("HTTP 502").detail).toContain("502");
    expect(friendlyError("Failed to fetch").title).toContain("ネットワーク");
    expect(friendlyError("よく分からない").detail).toBe("よく分からない");
  });
});
