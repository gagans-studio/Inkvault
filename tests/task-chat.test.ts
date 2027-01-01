import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { AgentOps } from "../src/server/agent-ops";
import { createApp } from "../src/server/app";
import { config as base, hermesKeysFrom } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { AppSettings } from "../src/server/settings";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";
import { TaskChat, createSseParser, freePrompt, systemPrompt } from "../src/server/task-chat";
import { applyChatEvent, CONTEXT_CLOSE, CONTEXT_OPEN, hasContext, itemsFromMessages, stripContext, toolSummary, chatSessionId, joinChatAgent, parseChatSessionId, splitChatAgent, type ChatItem, type ChatTool } from "../src/shared/task-chat";

// ---- 画面に出す項目の組み立て（Hermes の出来事の形は、Hermes の api_server.py のとおり） ----
describe("出来事から項目を組み立てる", () => {
  const run = (evs: [string, Record<string, unknown>][]) => evs.reduce<ChatItem[]>((a, [type, data]) => applyChatEvent(a, { type, data }), []);

  test("先に出した仮の発言は、user.message が来たら本物になり、二重に出ない", () => {
    const pending: ChatItem[] = [{ kind: "user", text: "進めて", pending: true, lid: "l1" }];
    const items = applyChatEvent(pending, { type: "user.message", data: { text: "進めて" } });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "user", text: "進めて" });
    expect((items[0] as { pending?: boolean; lid?: string }).pending).toBeUndefined();
    expect((items[0] as { lid?: string }).lid).toBeUndefined();
    // 文が違えば、仮のものは残して足す
    expect(applyChatEvent(pending, { type: "user.message", data: { text: "別の発言" } })).toHaveLength(2);
  });

  test("考え中・本文・道具・最後の返事が、順番どおりに並ぶ", () => {
    const items = run([
      ["user.message", { text: "進めて" }],
      ["tool.progress", { tool_name: "_thinking", delta: "まず" }],
      ["tool.progress", { tool_name: "_thinking", delta: "調べる" }],
      ["tool.started", { tool_name: "terminal", tool_call_id: "c1", preview: "ls", args: { command: "ls -la" } }],
      ["tool.completed", { tool_name: "terminal", tool_call_id: "c1", preview: "ls", args: { command: "ls -la" } }],
      ["assistant.delta", { delta: "でき" }],
      ["assistant.delta", { delta: "ました" }],
      ["assistant.completed", { content: "できました" }],
      ["run.completed", { usage: {} }],
    ]);
    expect(items.map((i) => i.kind)).toEqual(["user", "thinking", "tool", "assistant"]);
    expect((items[1] as { text: string }).text).toBe("まず調べる");
    expect((items[2] as ChatTool).status).toBe("done");
    expect((items[2] as ChatTool).args).toEqual({ command: "ls -la" });
    expect((items[3] as { text: string; streaming: boolean })).toMatchObject({ text: "できました", streaming: false });
  });

  test("並行の同名の道具は tool_call_id で取り違えない", () => {
    const items = run([
      ["tool.started", { tool_name: "x", tool_call_id: "a" }],
      ["tool.started", { tool_name: "x", tool_call_id: "b" }],
      ["tool.failed", { tool_name: "x", tool_call_id: "a" }],
    ]);
    expect(items.map((i) => (i as ChatTool).status)).toEqual(["error", "running"]);
  });

  test("途中の発言（commentary）は、すでに流れたものなら足さない", () => {
    expect(run([["assistant.commentary", { text: "確認します", already_streamed: true }]])).toEqual([]);
    expect(run([["assistant.commentary", { text: "確認します" }]]).length).toBe(1);
  });

  test("承認の依頼と答え、止めたとき・失敗したとき", () => {
    const a = run([["approval.request", { run_id: "r", request_id: "q1", command: "rm x", choices: ["once", "deny"] }]]);
    expect(a[0]).toMatchObject({ kind: "approval", answered: null });
    const b = applyChatEvent(a, { type: "approval.answered", data: { request_id: "q1", choice: "once" } });
    expect(b[0]).toMatchObject({ answered: "once" });
    const stopped = run([["tool.started", { tool_name: "t" }], ["run.cancelled", {}]]);
    expect((stopped[0] as ChatTool).status).toBe("error");
    expect(stopped[1]).toEqual({ kind: "note", text: "止めました" });
    expect(run([["run.failed", { error: "boom" }]])[0]).toEqual({ kind: "error", text: "うまくいきませんでした: boom" });
    expect(run([["error", { message: "bad" }]])[0]).toEqual({ kind: "error", text: "bad" });
  });

  test("知らない run.<状態> は終わった扱い（動いたままにしない）", () => {
    const items = run([["tool.started", { tool_name: "t" }], ["run.interrupted", {}]]);
    expect((items[0] as ChatTool).status).toBe("error");
  });

  test("履歴の行から組み立てる（thinking・tool_calls・tool の結果）", () => {
    const items = itemsFromMessages([
      { role: "user", content: "調べて", timestamp: 1_780_000_000 },
      { role: "assistant", content: "", reasoning_content: "考える", tool_calls: [{ id: "c1", function: { name: "web_search", arguments: '{"query":"inkvault"}' } }] },
      { role: "tool", tool_call_id: "c1", tool_name: "web_search", content: "結果の本文" },
      { role: "assistant", content: [{ type: "text", text: "見つけました" }] },
    ]);
    expect(items.map((i) => i.kind)).toEqual(["user", "thinking", "tool", "assistant"]);
    const t = items[2] as ChatTool;
    expect(t).toMatchObject({ name: "web_search", args: { query: "inkvault" }, result: "結果の本文", status: "done" });
    expect(toolSummary(t)).toBe("inkvault");
    expect((items[0] as { at: number }).at).toBe(1_780_000_000_000);
  });

  test("セッション名は決まった形", () => {
    expect(chatSessionId(12, "reki")).toBe("inkvault-task-12-reki");
    // 新規セッション（2つめ以降）は番号を付ける。最初の会話の名前は変えない（今までの履歴がそのまま使える）
    expect(chatSessionId(12, "reki", 1)).toBe("inkvault-task-12-reki");
    expect(chatSessionId(12, "reki", 3)).toBe("inkvault-task-12-reki-s3");
  });

  test("画面・API での会話の呼び名: reki / reki~2", () => {
    expect(splitChatAgent("reki")).toEqual({ agent: "reki", n: 1 });
    expect(splitChatAgent("reki~2")).toEqual({ agent: "reki", n: 2 });
    expect(splitChatAgent("reki~12")).toEqual({ agent: "reki", n: 12 });
    for (const bad of ["reki~1", "reki~0", "reki~", "reki~x", "reki~2~3", "~2", "", "../x"]) expect(splitChatAgent(bad)).toBeNull();
    expect(joinChatAgent("reki", 1)).toBe("reki");
    expect(joinChatAgent("reki", 4)).toBe("reki~4");
  });
});

describe("SSE の読み取り", () => {
  test("分割されて届いても、CRLF でも、フレームごとに取り出す", () => {
    const got: [string, string][] = [];
    const feed = createSseParser((e, d) => got.push([e, d]));
    feed("event: a\r\ndata: {\"x\":1}\r\n\r\n: keepalive\n\nevent: b\ndata: 1\n");
    feed("data: 2\n\n");
    expect(got).toEqual([["a", '{"x":1}'], ["b", "1\n2"]]);
  });
});

// ---- Hermes の API サーバーの代わり（鍵・/p/<名前>・/api/sessions・/chat/stream・/v1/runs/:id/* を、実物と同じ形で返す） ----
const KEY = "test-key";
interface Sess { rows: Record<string, unknown>[]; system?: string; turns: string[] }
const sessions = new Map<string, Sess>();
const calls: string[] = [];
let lastParts: { type: string; text?: string; image_url?: { url: string } }[] | null = null;
const waiters = new Map<string, (v: string) => void>();
let active = 0;
const made: TaskChat[] = [];
let mock: ReturnType<typeof Bun.serve>;

const frame = (event: string, data: Record<string, unknown>) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

beforeAll(() => {
  mock = Bun.serve({
    port: 0,
    async fetch(req) {
      const u = new URL(req.url);
      calls.push(`${req.method} ${u.pathname}`);
      const prof = u.pathname.match(/^\/p\/([^/]+)/)?.[1];
      if (req.headers.get("authorization") !== `Bearer ${prof ? `${KEY}-${prof}` : KEY}`) return Response.json({ error: { message: "Invalid gateway API key (API_SERVER_KEY)", code: "gateway_auth_failed" } }, { status: 401 });
      const path = u.pathname.replace(/^\/p\/[^/]+/, "");
      const m = path.match(/^\/api\/sessions\/([^/]+)(\/.*)?$/);
      if (req.method === "POST" && path === "/api/sessions") {
        const b = (await req.json()) as { id: string; system_prompt?: string };
        if (sessions.has(b.id)) return Response.json({ error: { message: "exists" } }, { status: 409 });
        sessions.set(b.id, { rows: [], system: b.system_prompt, turns: [] });
        return Response.json({ object: "hermes.session" }, { status: 201 });
      }
      if (req.method === "GET" && path === "/api/sessions") {
        // Hermes の一覧: このプロファイルのセッション（ここでは、どの相手の鍵でも全部返す。Inkvault 側が相手ごとの id で拾う）
        const off = Number(u.searchParams.get("offset") ?? 0);
        const all = [...sessions.entries()].map(([id, s]) => ({ id, title: `Inkvault ${id}`, message_count: s.rows.length, last_active: 1_700_000_000 + s.rows.length, preview: "こんにちは" }));
        all.push({ id: "other-session", title: "別の用途", message_count: 3, last_active: 1, preview: "" });
        const data = all.slice(off, off + 200);
        return Response.json({ object: "list", data, has_more: off + 200 < all.length });
      }
      if (m && req.method === "GET" && m[2] === "/messages") {
        const s = sessions.get(m[1]);
        if (!s) return Response.json({ error: { message: "Session not found" } }, { status: 404 });
        return Response.json({ object: "list", session_id: m[1], data: s.rows });
      }
      if (m && req.method === "POST" && m[2] === "/chat/stream") {
        const s = sessions.get(m[1])!;
        const { input: raw } = (await req.json()) as { input: string | { type: string; text?: string }[] };
        const sent = typeof raw === "string" ? raw : (raw[0].text ?? "");
        s.turns.push(sent);
        if (typeof raw !== "string") lastParts = raw;
        const input = stripContext(sent); // 動きの切り替えは、言った言葉で見る
        const runId = `run_${sessions.size}_${s.rows.length}`;
        const enc = new TextEncoder();
        const stream = new ReadableStream({
          async start(ctl) {
            active++;
            const w = (e: string, d: Record<string, unknown>) => {
              try {
                ctl.enqueue(enc.encode(frame(e, { run_id: runId, ...d })));
              } catch {
                // 受け取り側が切れたあと（止めた・時間切れ）は、書けなくてよい
              }
            };
            w("run.started", { user_message: { role: "user", content: sent } });
            w("tool.progress", { tool_name: "_thinking", delta: "考え中" });
            if (input === "approve") {
              w("approval.request", { request_id: "q1", command: "rm -rf x", description: "危険", choices: ["once", "deny"] });
              const choice = await new Promise<string>((r) => waiters.set(runId, r));
              w("tool.started", { tool_name: "terminal", tool_call_id: "c1", preview: "rm", args: { command: "rm -rf x" } });
              w("tool.completed", { tool_name: "terminal", tool_call_id: "c1", preview: "rm", args: { command: "rm -rf x" } });
              w("assistant.delta", { delta: `選択: ${choice}` });
              w("assistant.completed", { content: `選択: ${choice}` });
              w("run.completed", { usage: {} });
            } else if (input === "slow") {
              w("assistant.delta", { delta: "..." });
              const why = await new Promise<string>((r) => waiters.set(runId, r));
              w("assistant.completed", { content: "" });
              w(why === "stop" ? "run.cancelled" : "run.completed", {});
            } else if (input === "boom") {
              w("error", { message: "モデルが落ちました" });
            } else {
              w("tool.started", { tool_name: "inkvault", tool_call_id: "c1", preview: "task_get", args: { id: 1 } });
              w("tool.completed", { tool_name: "inkvault", tool_call_id: "c1", preview: "task_get", args: { id: 1 } });
              w("assistant.delta", { delta: "了解" });
              w("assistant.delta", { delta: "です" });
              w("assistant.completed", { content: "了解です" });
              s.rows.push({ role: "user", content: sent }, { role: "assistant", content: "", tool_calls: [{ id: "c1", function: { name: "inkvault", arguments: '{"id":1}' } }] }, { role: "tool", tool_call_id: "c1", content: "ok" }, { role: "assistant", content: "了解です" });
              w("run.completed", { usage: { total_tokens: 10 } });
            }
            w("done", {});
            active--;
            try {
              ctl.close();
            } catch {
              // すでに閉じている
            }
          },
        });
        return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
      }
      const r = path.match(/^\/v1\/runs\/([^/]+)\/(approval|stop)$/);
      if (r && req.method === "POST") {
        const b = (await req.json()) as { choice?: string; request_id?: string };
        calls.push(`  body ${JSON.stringify(b)}`);
        waiters.get(r[1])?.(r[2] === "stop" ? "stop" : b.choice ?? "");
        return Response.json({ ok: true });
      }
      return new Response("not found", { status: 404 });
    },
  });
});
afterAll(() => mock.stop(true));
// 前のテストの実行を残さない（動いているものを止めて、終わるまで待つ）
afterEach(async () => {
  for (const r of waiters.values()) r("stop");
  waiters.clear();
  const end = Date.now() + 2000;
  while ((active > 0 || made.some((c) => [...(c as unknown as { convs: Map<string, { running: boolean }> }).convs.values()].some((v) => v.running))) && Date.now() < end) await Bun.sleep(10);
});

function setup(over: Partial<{ photos: (id: string) => Promise<{ mime: string; data: Uint8Array } | null>; key: string; keys: Record<string, string>; maxRunMs: number; maxRuns: number; onReply: (taskId: number, agent: string, text: string, watched: boolean) => void; onRun: (taskId: number, agent: string, running: boolean) => void; onApproval: (taskId: number, agent: string, requestId: string, what: string | null) => void }> = {}) {
  sessions.clear();
  calls.length = 0;
  const store = new Store(":memory:");
  const tasks = new TaskStore(store.db, "TASK");
  const t = tasks.create({ title: "見積を出す", body: "金額は税込で", due: "2026-12-30" }, "owner");
  const chat = new TaskChat({ url: `http://127.0.0.1:${mock.port}`, key: over.key ?? KEY, keys: over.keys ?? { reki: `${KEY}-reki` }, defaultAgent: "mica", photos: over.photos, sessions: new AppSettings(store.db), maxRunMs: over.maxRunMs ?? 5000, maxRuns: over.maxRuns ?? 4, onReply: over.onReply, onRun: over.onRun, onApproval: over.onApproval });
  made.push(chat);
  const cfg = { ...base, devNoAuth: true };
  const app = createApp(cfg, new Hub(cfg, store, null), store, ".", { tasks, chat });
  const post = (path: string, body: unknown) => app.request(`/api/task-chat/${t.id}/${path}`, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  return { app, chat, tasks, t, post };
}
const until = async (f: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await Bun.sleep(10);
  expect(f()).toBe(true);
};

describe("タスクの会話（Hermes の API サーバーにつなぐ）", () => {
  test("鍵が無ければ使えない（相手の一覧も空）", async () => {
    const { app, post } = setup({ key: "", keys: {} });
    const j = (await (await app.request("/api/task-chat/agents")).json()) as { enabled: boolean; agents: unknown[] };
    expect(j).toEqual({ enabled: false, agents: [] });
    expect((await post("mica/send", { text: "hi" })).status).toBe(404);
  });

  test("写真つきの発言は、Hermes に text + image_url（data URL）で届く。多すぎれば送らない", async () => {
    const A = "a".repeat(24);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9]);
    const { post, chat } = setup({ photos: async () => ({ mime: "image/jpeg", data: jpeg }) });
    lastParts = null;
    const r = await post("mica/send", { text: `これ見て\n![写真](/api/attachments/${A})` });
    expect(r.status).toBe(200);
    await until(() => lastParts !== null);
    expect(lastParts![0].type).toBe("text");
    expect(lastParts![0].text).toContain(`/api/attachments/${A}`);
    expect(lastParts![1].image_url?.url).toStartWith("data:image/jpeg;base64,");
    await until(() => chat.workingTaskIds().length === 0);
    const many = Array.from({ length: 5 }, (_, i) => `![x](/api/attachments/${String(i).repeat(24)})`).join("\n");
    const bad = await post("reki/send", { text: many });
    expect(bad.status).toBe(400);
    expect(chat.workingTaskIds()).toEqual([]); // 送れなかった発言で、実行中のままにならない
  });

  test("task_chat_get: 別のエージェントの会話も読める（自分の会話だけに閉じない）", async () => {
    const { chat, tasks, t, post } = setup();
    const got: { type: string }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => got.push(e));
    expect((await post("reki/send", { text: "金額を確認して" })).status).toBe(200);
    await until(() => got.some((e) => e.type === "run.completed"));
    const ops = new AgentOps(null as never, tasks, () => {}, null as never, null as never, null as never, null as never, null, chat);
    const all = (await ops.run("task.chat", { id: t.id }, "hermes/mica")) as { conversations: { agent: string; session: number; messages: { role: string; text: string }[] }[] };
    const reki = all.conversations.find((c) => c.agent === "reki")!;
    expect(reki.session).toBe(1);
    expect(reki.messages[0]).toEqual({ role: "user", text: "金額を確認して" }); // 前提（CONTEXT）は出ない
    expect(all.conversations.some((c) => c.agent === "mica")).toBe(false); // 話していない相手は出ない
    const one = (await ops.run("task.chat", { id: t.id, agent: "reki", session: 1, limit: 1 }, "x")) as { conversations: unknown[] };
    expect(one.conversations).toHaveLength(1);
    await expect(ops.run("task.chat", { id: t.id, agent: "no-such" }, "x")).rejects.toThrow();
  });

  test("前提は会話の最初の発言にだけ付く。2回目以降は付かず、画面の履歴にも出ない", async () => {
    const { app, chat, t, post } = setup();
    const got: { type: string }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => got.push(e));
    expect((await post("reki/send", { text: "一つ目" })).status).toBe(200);
    await until(() => got.some((e) => e.type === "run.completed"));
    got.length = 0;
    expect((await post("reki/send", { text: "二つ目" })).status).toBe(200);
    await until(() => got.some((e) => e.type === "run.completed"));
    const s = sessions.get(chatSessionId(t.id, "reki"))!;
    expect(s.turns).toHaveLength(2);
    expect(s.turns[0]).toContain("見積を出す");
    expect(s.turns[0].endsWith("一つ目")).toBe(true);
    expect(s.turns[1]).toBe("二つ目");
    // 画面の履歴では、前提の囲みは取り除かれて、言った言葉だけが出る
    const h = (await (await app.request(`/api/task-chat/${t.id}/reki`)).json()) as { items: ChatItem[] };
    expect(h.items.filter((i) => i.kind === "user").map((i) => (i as { text: string }).text)).toEqual(["一つ目", "二つ目"]);
  });

  test("前提がまだ入っていない以前からの会話には、次の発言に1回だけ付く", async () => {
    const { chat, t, post } = setup();
    const id = chatSessionId(t.id, "reki");
    sessions.set(id, { rows: [{ role: "user", content: "むかしの発言" }, { role: "assistant", content: "はい" }], turns: [] });
    const got: { type: string }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => got.push(e));
    expect((await post("reki/send", { text: "これは？" })).status).toBe(200);
    await until(() => got.some((e) => e.type === "run.completed"));
    expect(sessions.get(id)!.turns[0]).toContain("聞き返さず");
  });

  test("前提の囲みの取り除き・有無の判定", () => {
    const wrapped = `${CONTEXT_OPEN}\n前提\n複数行\n${CONTEXT_CLOSE}\n\nこんにちは`;
    expect(stripContext(wrapped)).toBe("こんにちは");
    expect(stripContext("ふつうの発言")).toBe("ふつうの発言");
    expect(hasContext([{ role: "user", content: wrapped }])).toBe(true);
    expect(hasContext([{ role: "user", content: "こんにちは" }, { role: "assistant", content: CONTEXT_OPEN }])).toBe(false);
  });

  test("working: 返事をしている間だけ、そのタスクが出る。終わって誰も見ていなければ onReply（未読）", async () => {
    const replies: [number, string][] = [];
    const { app, t, post } = setup({ onReply: (id, a) => replies.push([id, a]) });
    const working = async () => ((await (await app.request("/api/task-chat/working")).json()) as { ids: number[] }).ids;
    expect(await working()).toEqual([]);
    expect((await post("reki/send", { text: "slow" })).status).toBe(200);
    await until(() => waiters.size > 0);
    expect(await working()).toEqual([t.id]);
    for (const r of waiters.values()) r("go");
    await until(() => replies.length === 1);
    expect(replies).toEqual([[t.id, "reki"]]);
    expect(await working()).toEqual([]);
  });

  test("working: 画面で見ている人がいても onReply は呼ぶ（watched = true。未読にして、見ている画面が既読にする）。止めた・失敗は呼ばない", async () => {
    const replies: [number, boolean][] = [];
    const { chat, t, post } = setup({ onReply: (id, _a, _t, watched) => replies.push([id, watched]) });
    const got: { type: string }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => got.push(e));
    expect((await post("reki/send", { text: "slow" })).status).toBe(200);
    await until(() => waiters.size > 0);
    for (const r of waiters.values()) r("go");
    await until(() => got.some((e) => e.type === "run.completed"));
    await until(() => replies.length === 1);
    expect(replies).toEqual([[t.id, true]]);
    expect(chat.workingTaskIds()).toEqual([]);
    replies.length = 0;
    const lone = setup({ onReply: (id, _a, _t, watched) => replies.push([id, watched]) });
    expect((await lone.post("reki/send", { text: "boom" })).status).toBe(200);
    await until(() => lone.chat.workingTaskIds().length === 0 && calls.some((c) => c.includes("chat/stream")));
    await Bun.sleep(50);
    expect(replies).toEqual([]);
  });

  test("鍵のある相手だけ話せる（名前つきの鍵が無ければ、その相手は出ない）", async () => {
    const { app, post } = setup({ keys: {} });
    const j = (await (await app.request("/api/task-chat/agents")).json()) as { agents: { id: string }[] };
    expect(j.agents.map((a) => a.id)).toEqual(["mica"]);
    expect((await post("reki/send", { text: "hi" })).status).toBe(404);
  });

  test("名前つきの相手に default の鍵を使い回さない（鍵違いの案内に、その相手の変数名が出る）", async () => {
    const { post } = setup({ keys: { reki: KEY } });
    const r = await post("reki/send", { text: "hi" });
    expect(r.status).toBe(502);
    expect(await r.text()).toContain("INKVAULT_HERMES_KEY_REKI");
  });

  test("INKVAULT_HERMES_KEY_<名前> を読む", () => {
    expect(hermesKeysFrom({ INKVAULT_HERMES_KEY_REKI: " k1 ", INKVAULT_HERMES_KEY_Aoi: "k2", INKVAULT_HERMES_KEY_X: "", INKVAULT_HERMES_KEY: "d", OTHER: "z" })).toEqual({ reki: "k1", aoi: "k2" });
  });

  test("相手の一覧は、名前なしで呼ぶ相手＋鍵のある相手", async () => {
    const { app } = setup();
    const j = (await (await app.request("/api/task-chat/agents")).json()) as { enabled: boolean; agents: { id: string }[] };
    expect(j.enabled).toBe(true);
    expect(j.agents.map((a) => a.id)).toEqual(["mica", "reki"]);
  });

  test("一覧に無い相手・存在しないタスクには送れない", async () => {
    const { post, app } = setup();
    expect((await post("stranger/send", { text: "hi" })).status).toBe(404);
    expect((await app.request("/api/task-chat/9999/reki")).status).toBe(404);
    expect((await post("reki/send", { text: "  " })).status).toBe(400);
  });

  test("送る → 会話を作る（題・本文を前提に）→ 返事が流れる → 履歴に道具の結果まで残る", async () => {
    const { app, chat, t, post } = setup();
    const got: { type: string; seq: number }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => got.push(e));
    expect((await post("reki/send", { text: "進めて" })).status).toBe(200);
    await until(() => got.some((e) => e.type === "run.completed"));
    expect(got.map((e) => e.type)).toEqual(["user.message", "tool.progress", "tool.started", "tool.completed", "assistant.delta", "assistant.delta", "assistant.completed", "run.completed"]);
    const s = sessions.get(chatSessionId(t.id, "reki"))!;
    // 前提は作成時の system_prompt ではなく、最初の発言の前に囲んで付ける（エージェント自身の人格の前提を上書きしない）
    expect(s.system).toBeUndefined();
    expect(s.turns).toHaveLength(1);
    expect(s.turns[0]).toContain("見積を出す");
    expect(s.turns[0]).toContain("金額は税込で");
    expect(s.turns[0]).toContain(`id: ${t.id}`);
    expect(s.turns[0]).toContain("聞き返さず");
    expect(s.turns[0]).toContain("task_get");
    expect(calls.some((c) => c === `POST /p/reki/api/sessions/${chatSessionId(t.id, "reki")}/chat/stream`)).toBe(true);
    const h = (await (await app.request(`/api/task-chat/${t.id}/reki`)).json()) as { items: ChatItem[]; running: boolean; after: number };
    expect(h.running).toBe(false);
    expect(h.items.map((i) => i.kind)).toEqual(["user", "tool", "assistant"]);
    expect((h.items[1] as ChatTool).result).toBe("ok");
    expect(h.after).toBe(got.at(-1)!.seq);
    // 名前なしの相手は /p/ を付けない
    await post("mica/send", { text: "やあ" });
    await until(() => calls.some((c) => c.includes(`POST /api/sessions/${chatSessionId(t.id, "mica")}/chat/stream`)));
  });

  test("途中で受け直すと、続きから届く（番号）", async () => {
    const { chat, t, post } = setup();
    const a: number[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => a.push(e.seq));
    await post("reki/send", { text: "進めて" });
    await until(() => a.length >= 8);
    const b: number[] = [];
    chat.subscribe(t.id, "reki", a[3], (e) => b.push(e.seq));
    expect(b).toEqual(a.slice(4));
  });

  test("返事の途中は、2つ目を送れない。履歴は実行前までで、中身は出来事から", async () => {
    const { app, chat, t, post } = setup();
    const got: { type: string; data: Record<string, unknown> }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => got.push(e));
    await post("reki/send", { text: "slow" });
    await until(() => got.some((e) => e.type === "assistant.delta"));
    expect((await post("reki/send", { text: "もう1つ" })).status).toBe(409);
    const h = (await (await app.request(`/api/task-chat/${t.id}/reki`)).json()) as { items: ChatItem[]; running: boolean; after: number };
    expect(h.running).toBe(true);
    expect(h.items).toEqual([]);
    expect(h.after).toBe(0);
    expect((await post("reki/stop", {})).status).toBe(200);
    await until(() => got.some((e) => e.type === "run.cancelled"));
    await until(() => !chat["conv"](t.id, "reki").running);
    expect(calls.some((c) => /POST \/p\/reki\/v1\/runs\/.+\/stop/.test(c))).toBe(true);
    // 止めたあとは、また送れる
    expect((await post("reki/send", { text: "進めて" })).status).toBe(200);
  });

  test("実行中に送る: 順番待ちは、返事が終わってから順に送られる", async () => {
    const { app, chat, t, post } = setup();
    const got: { type: string; data: Record<string, unknown> }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => got.push(e));
    await post("reki/send", { text: "slow" });
    await until(() => got.some((e) => e.type === "assistant.delta"));
    expect((await post("reki/send", { text: "次にこれ", mode: "queue" })).status).toBe(200);
    expect((await post("reki/send", { text: "その次", mode: "queue" })).status).toBe(200);
    const h = (await (await app.request(`/api/task-chat/${t.id}/reki`)).json()) as { queue: string[] };
    expect(h.queue).toEqual(["次にこれ", "その次"]);
    expect(got.filter((e) => e.type === "queue.updated").length).toBe(2);
    for (const r of waiters.values()) r("go"); // slow が最後まで届く
    await until(() => got.filter((e) => e.type === "user.message").length === 3);
    expect(got.filter((e) => e.type === "user.message").map((e) => e.data.text)).toEqual(["slow", "次にこれ", "その次"]);
    await until(() => !chat["conv"](t.id, "reki").running && chat["conv"](t.id, "reki").queue.length === 0);
  });

  test("実行中に送る: 割り込みは、いまの返事を止めてすぐ送る。順番待ちは上限と取り消し", async () => {
    const { chat, t, post } = setup();
    const got: { type: string; data: Record<string, unknown> }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => got.push(e));
    await post("reki/send", { text: "slow" });
    await until(() => got.some((e) => e.type === "assistant.delta"));
    for (let i = 0; i < 5; i++) expect((await post("reki/send", { text: `q${i}`, mode: "queue" })).status).toBe(200);
    expect((await post("reki/send", { text: "あふれ", mode: "queue" })).status).toBe(429);
    expect((await post("reki/queue/clear", {})).status).toBe(200);
    expect(chat["conv"](t.id, "reki").queue).toEqual([]);
    expect((await post("reki/send", { text: "割り込み", mode: "interrupt" })).status).toBe(200);
    expect(got.some((e) => e.type === "run.cancelled")).toBe(true);
    expect(got.filter((e) => e.type === "user.message").map((e) => e.data.text)).toEqual(["slow", "割り込み"]);
    expect((await post("reki/send", { text: "x", mode: "bogus" })).status).toBe(400);
  });

  test("実行中に送る: 止めたときは、順番待ちを勝手に続けず空にする", async () => {
    const { chat, t, post } = setup();
    const got: { type: string; data: Record<string, unknown> }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => got.push(e));
    await post("reki/send", { text: "slow" });
    await until(() => got.some((e) => e.type === "assistant.delta"));
    await post("reki/send", { text: "あとで", mode: "queue" });
    await post("reki/stop", {});
    await until(() => got.some((e) => e.type === "run.cancelled"));
    await until(() => !chat["conv"](t.id, "reki").running);
    await Bun.sleep(50);
    expect(got.filter((e) => e.type === "user.message").length).toBe(1);
    expect(chat["conv"](t.id, "reki").queue).toEqual([]);
  });

  test("通知の材料: 実行の開始・終了、返事の本文、承認の依頼と取り下げ（見ている人がいなければ）", async () => {
    const log: string[] = [];
    const { post } = setup({
      onRun: (id, a, on) => log.push(`run:${id}:${a}:${on}`),
      onReply: (id, a, text) => log.push(`reply:${id}:${a}:${text}`),
      onApproval: (id, a, rid, what) => log.push(`approval:${id}:${a}:${rid}:${what}`),
    });
    await post("reki/send", { text: "ふつう" });
    await until(() => log.some((l) => l.startsWith("reply:")));
    expect(log[0]).toMatch(/^run:\d+:reki:true$/);
    expect(log.filter((l) => l.startsWith("run:"))).toHaveLength(2);
    expect(log.find((l) => l.startsWith("reply:"))).toMatch(/^reply:\d+:reki:了解です$/);
    // 承認: 依頼が出て、答えると取り下げられる
    log.length = 0;
    await post("reki/send", { text: "approve" });
    await until(() => log.some((l) => l.includes(":q1:危険 rm -rf x")));
    expect((await post("reki/approval", { requestId: "q1", choice: "once" })).status).toBe(200);
    await until(() => log.some((l) => l.endsWith(":q1:null")));
    await until(() => log.filter((l) => l.startsWith("run:")).length === 2);
  });

  test("通知の材料: 画面で見ている人がいれば、承認の通知は出さない", async () => {
    const asks: string[] = [];
    const { chat, t, post } = setup({ onApproval: (_i, _a, rid, what) => what !== null && asks.push(rid) });
    const got: { type: string }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => got.push(e));
    await post("reki/send", { text: "approve" });
    await until(() => got.some((e) => e.type === "approval.request"));
    expect(asks).toEqual([]);
    await post("reki/approval", { requestId: "q1", choice: "once" });
    await until(() => got.some((e) => e.type === "run.completed"));
  });

  test("承認待ちのタスク: 依頼が出ている間だけ waitingTaskIds に出る（丸のアニメーション用）", async () => {
    const { chat, t, post } = setup();
    const got: { type: string }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => got.push(e));
    expect(chat.waitingTaskIds()).toEqual([]);
    await post("reki/send", { text: "approve" });
    await until(() => got.some((e) => e.type === "approval.request"));
    expect(chat.waitingTaskIds()).toEqual([t.id]);
    expect(chat.workingTaskIds()).toEqual([t.id]);
    await post("reki/approval", { requestId: "q1", choice: "once" });
    expect(chat.waitingTaskIds()).toEqual([]);
    await until(() => got.some((e) => e.type === "run.completed"));
  });

  test("承認: 選べる答えだけ通り、Hermes に request_id つきで届く", async () => {
    const { chat, t, post } = setup();
    const got: { type: string; data: Record<string, unknown> }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => got.push(e));
    await post("reki/send", { text: "approve" });
    await until(() => got.some((e) => e.type === "approval.request"));
    expect((await post("reki/approval", { requestId: "q1", choice: "always" })).status).toBe(400);
    expect((await post("reki/approval", { requestId: "nope", choice: "once" })).status).toBe(409);
    expect((await post("reki/approval", { requestId: "q1", choice: "once" })).status).toBe(200);
    await until(() => got.some((e) => e.type === "run.completed"));
    expect(calls).toContain('  body {"choice":"once","request_id":"q1"}');
    const items = got.reduce<ChatItem[]>((a, e) => applyChatEvent(a, e), []);
    expect(items.find((i) => i.kind === "approval")).toMatchObject({ answered: "once" });
    expect(items.at(-1)).toMatchObject({ kind: "assistant", text: "選択: once" });
  });

  test("Hermes のエラーは、止まらずに画面へ知らせて、また送れる", async () => {
    const { chat, t, post } = setup();
    const got: { type: string; data: Record<string, unknown> }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => got.push(e));
    await post("reki/send", { text: "boom" });
    await until(() => got.some((e) => e.type === "error"));
    await until(() => !chat["conv"](t.id, "reki").running);
    expect(got.map((e) => e.type)).not.toContain("run.failed");
    expect((await post("reki/send", { text: "進めて" })).status).toBe(200);
  });

  test("鍵が違えば 502 で、鍵の値は返さない", async () => {
    const { post } = setup({ key: "wrong" });
    const r = await post("mica/send", { text: "hi" });
    expect(r.status).toBe(502);
    const t = await r.text();
    expect(t).toContain("INKVAULT_HERMES_KEY");
    expect(t).not.toContain("wrong");
  });

  test("時間切れは run.failed で知らせて、場所を空ける", async () => {
    const { chat, t, post } = setup({ maxRunMs: 150 });
    const got: { type: string; data: Record<string, unknown> }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => got.push(e));
    await post("reki/send", { text: "slow" });
    await until(() => got.some((e) => e.type === "run.failed"));
    expect(String(got.find((e) => e.type === "run.failed")!.data.error)).toContain("時間切れ");
    await until(() => !chat["conv"](t.id, "reki").running);
  });

  test("同時に動かせる数を超えると 429", async () => {
    const { t, post, chat } = setup({ maxRuns: 1 });
    const got: { type: string }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => got.push(e));
    await post("reki/send", { text: "slow" });
    expect((await post("mica/send", { text: "hi" })).status).toBe(429);
    await post("reki/stop", {});
    await until(() => got.some((e) => e.type === "run.cancelled"));
  });

  test("画面への中継（SSE）は、番号つきで流れる", async () => {
    const { app, chat, t, post } = setup();
    await post("reki/send", { text: "進めて" });
    await until(() => chat["conv"](t.id, "reki").running === false);
    const res = await app.request(`/api/task-chat/${t.id}/reki/stream?after=0`);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    let text = "";
    const end = Date.now() + 3000;
    while (!text.includes("run.completed") && Date.now() < end) text += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    expect(text).toContain("id: 1\n");
    expect(text).toContain("event: chat");
    expect(text).toContain('"type":"user.message"');
    // Last-Event-ID があれば、そこより後だけ
    const res2 = await app.request(`/api/task-chat/${t.id}/reki/stream`, { headers: { "Last-Event-ID": "7" } });
    const r2 = res2.body!.getReader();
    let t2 = "";
    const end2 = Date.now() + 3000;
    while (!t2.includes("run.completed") && Date.now() < end2) t2 += new TextDecoder().decode((await r2.read()).value);
    await r2.cancel();
    expect(t2).not.toContain("id: 7\n");
    expect(t2).toContain("id: 8\n");
  });

  test("新規セッション: 同じ相手と新しい会話を始められる。履歴は別々で、前提は新しい会話の最初に付く", async () => {
    const { app, chat, t, post } = setup();
    const j = async (path: string, init?: RequestInit) => (await app.request(`/api/task-chat/${t.id}/${path}`, init)).json() as Promise<Record<string, unknown>>;
    expect(await j("reki/sessions")).toEqual({ ok: true, count: 1 });
    expect((await post("reki~2/send", { text: "まだ無い" })).status).toBe(404);

    const g1: { type: string }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => g1.push(e));
    expect((await post("reki/send", { text: "一つ目の会話" })).status).toBe(200);
    await until(() => g1.some((e) => e.type === "run.completed"));

    expect(await j("reki/sessions", { method: "POST" })).toEqual({ ok: true, count: 2, n: 2 });
    expect(await j("reki/sessions")).toEqual({ ok: true, count: 2 });
    const g2: { type: string }[] = [];
    chat.subscribe(t.id, "reki", 0, (e) => g2.push(e), 2);
    expect((await post("reki~2/send", { text: "二つ目の会話" })).status).toBe(200);
    await until(() => g2.some((e) => e.type === "run.completed"));
    expect(g1.filter((e) => e.type === "run.completed")).toHaveLength(1);

    const a = sessions.get(chatSessionId(t.id, "reki"))!;
    const b = sessions.get(chatSessionId(t.id, "reki", 2))!;
    expect(a.turns).toHaveLength(1);
    expect(a.turns[0].endsWith("一つ目の会話")).toBe(true);
    expect(b.turns).toHaveLength(1);
    expect(b.turns[0]).toContain("見積を出す"); // 新しい会話の最初にも、タスクの前提が付く
    expect(b.turns[0].endsWith("二つ目の会話")).toBe(true);

    const h = (await j("reki~2")) as { items: { kind: string; text?: string }[] };
    expect(h.items.filter((i) => i.kind === "user").map((i) => i.text)).toEqual(["二つ目の会話"]);
    const h1 = (await j("reki")) as { items: { kind: string; text?: string }[] };
    expect(h1.items.filter((i) => i.kind === "user").map((i) => i.text)).toEqual(["一つ目の会話"]);
  });

  test("新規セッションは20個まで。置き場が無いときは使えない", async () => {
    const { app, t } = setup();
    for (let i = 2; i <= 20; i++) expect((await app.request(`/api/task-chat/${t.id}/reki/sessions`, { method: "POST" })).status).toBe(200);
    const over = await app.request(`/api/task-chat/${t.id}/reki/sessions`, { method: "POST" });
    expect(over.status).toBe(409);
    expect(((await (await app.request(`/api/task-chat/${t.id}/reki/sessions`)).json()) as { count: number }).count).toBe(20);
    expect((await app.request(`/api/task-chat/${t.id}/reki~21`)).status).toBe(404);
  });

  test("タスクに結び付けない会話（番号 0）: 送れて、前提はタスクの話でなく、working・未読には出ない。履歴は別々", async () => {
    const replies: number[] = [];
    const { app, chat, t, post } = setup({ onReply: (id) => replies.push(id) });
    const free = (path: string, body?: unknown) => app.request(`/api/task-chat/0/${path}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
    const got: { type: string }[] = [];
    chat.subscribe(0, "reki", 0, (e) => got.push(e));
    expect((await free("reki/send", { text: "雑談です" })).status).toBe(200);
    await until(() => got.some((e) => e.type === "run.completed"));
    const s = sessions.get(chatSessionId(0, "reki"))!;
    expect(s.turns[0]).toContain("Agent");
    expect(s.turns[0]).not.toContain("聞き返さず");
    expect(s.turns[0].endsWith("雑談です")).toBe(true);
    // 履歴には言った言葉だけが出る。タスクの会話とは別のセッション
    const h = (await (await free("reki")).json()) as { items: ChatItem[] };
    expect(h.items.filter((i) => i.kind === "user").map((i) => (i as { text: string }).text)).toEqual(["雑談です"]);
    expect(sessions.has(chatSessionId(t.id, "reki"))).toBe(false);
    // 新規セッションも使える
    expect(((await (await app.request("/api/task-chat/0/reki/sessions", { method: "POST" })).json()) as { n: number }).n).toBe(2);
    // 返事の最中でも、working（タスクの丸）には出ない。負の番号は断る
    expect((await free("reki/send", { text: "slow" })).status).toBe(200);
    await until(() => waiters.size > 0);
    expect(((await (await app.request("/api/task-chat/working")).json()) as { ids: number[]; waiting: number[] })).toEqual({ ids: [], waiting: [] });
    expect((await app.request("/api/task-chat/-1/reki")).status).toBe(400);
  });

  test("タスクの会話の前提は、これまでどおりタスクの話（チャットの前提と混ざらない）", () => {
    expect(systemPrompt({ id: 7, ref: "TOH-7", title: "見積", body: "", status: "todo" })).toContain("TOH-7");
    expect(freePrompt()).not.toContain("TOH-");
  });
});

describe("会話の履歴（Inkvault 経由で開いた会話の一覧）", () => {
  test("セッション id から、タスク・会話の番号に戻せる。Inkvault のものでなければ null", () => {
    expect(parseChatSessionId(chatSessionId(12, "reki", 1), "reki")).toEqual({ taskId: 12, n: 1 });
    expect(parseChatSessionId(chatSessionId(12, "reki", 3), "reki")).toEqual({ taskId: 12, n: 3 });
    expect(parseChatSessionId(chatSessionId(0, "mica", 2), "mica")).toEqual({ taskId: 0, n: 2 });
    // 別の相手の id・形の違うもの・-s1（1つめは接尾辞なし）は拾わない
    expect(parseChatSessionId(chatSessionId(12, "reki", 3), "mica")).toBeNull();
    expect(parseChatSessionId("inkvault-task-12-reki-s1", "reki")).toBeNull();
    expect(parseChatSessionId("other-session", "reki")).toBeNull();
    expect(parseChatSessionId("inkvault-task-x-reki", "reki")).toBeNull();
  });

  test("タスクからも、チャットの画面からも開いた会話が、新しい順にまとめて出る。中身の無い会話・Inkvault 以外は出ない", async () => {
    const { app, t, post } = setup();
    await post("reki/send", { text: "こんにちは" });
    await until(() => (sessions.get(chatSessionId(t.id, "reki"))?.rows.length ?? 0) > 0 || sessions.has(chatSessionId(t.id, "reki")));
    // 画面から開いた会話（タスク 0）
    sessions.set(chatSessionId(0, "reki"), { rows: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }] as never, system: undefined, turns: [] });
    // 中身の無い会話
    sessions.set(chatSessionId(0, "reki", 2), { rows: [], system: undefined, turns: [] });
    const j = (await (await app.request("/api/task-chat/history")).json()) as { rows: { taskId: number; agent: string; n: number; title: string }[]; failed: string[] };
    const mine = j.rows.filter((r) => r.agent === "reki");
    expect(mine.map((r) => [r.taskId, r.n]).sort()).toEqual([[0, 1], [t.id, 1]].sort());
    expect(mine.find((r) => r.taskId === t.id)?.title).toBe("見積を出す"); // タスクの今の題に置き換わる
    expect(mine.find((r) => r.taskId === 0)?.title).toBe("Agent");
    expect(j.rows.some((r) => r.title === "別の用途")).toBe(false);
    expect(j.failed).toEqual([]);
  });

  test("鍵が合わない相手は飛ばし、ほかの相手の一覧は返す", async () => {
    const { app } = setup({ keys: { reki: "wrong" } });
    sessions.set(chatSessionId(0, "mica"), { rows: [{ role: "user", content: "a" }] as never, system: undefined, turns: [] });
    const j = (await (await app.request("/api/task-chat/history")).json()) as { rows: { agent: string }[]; failed: string[] };
    expect(j.failed).toEqual(["reki"]);
    expect(j.rows.map((r) => r.agent)).toEqual(["mica"]);
  });
});
