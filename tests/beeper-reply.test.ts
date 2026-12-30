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
    calls.push({ args, stdin: typeof stdin === "string" ? stdin : new TextDecoder().decode(stdin) });
    if (fail) return { code: 1, out: "", err: fail };
    if (args[0] === "media") {
      const id = args[2];
      if (id === "gone") return { code: 1, out: "", err: "その添付は見つからない" };
      const data = id === "html" ? new TextEncoder().encode("<html><script>alert(1)</script></html>") : Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 40 }, (_, i) => i)]);
      const head = new TextEncoder().encode(JSON.stringify({ mime: id === "html" ? "image/jpeg" : "image/jpeg", name: "a.jpg", size: data.length }) + "\n");
      return { code: 0, out: "", err: "", bytes: Uint8Array.from([...head, ...data]) };
    }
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
  const ops = new AgentOps(memos, tasks, () => {}, null, null, null, replies);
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

  test("写真を送る: 先頭に JSON、続けて中身をコマンドへ。種類は中身で決め、記録に残す。メールは断る", async () => {
    const { req, beeperTask, fb, tasks } = setup();
    const t = beeperTask();
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 40 }, (_, i) => i)]);
    const r = await req(`/api/apptasks/${t.id}/reply-photo?name=a.jpg&caption=${encodeURIComponent("これです")}&replyTo=${encodeURIComponent("$ev1:b")}`, { method: "POST", body: jpeg });
    expect(r.status).toBe(200);
    const c = fb.calls.at(-1)!;
    expect(c.args).toEqual(["sendfile", "120", "--reply-to", "$ev1:b"]);
    expect(c.stdin.split("\n")[0]).toBe(JSON.stringify({ name: "a.jpg", caption: "これです" }));
    expect(tasks.events(t.id).some((e) => e.kind === "comment" && e.text.includes("写真を送った") && e.text.includes("これです"))).toBe(true);
    const n = fb.calls.length;
    const html = await req(`/api/apptasks/${t.id}/reply-photo?name=a.jpg`, { method: "POST", body: new TextEncoder().encode("<html><script>1</script></html>") });
    expect(html.status).toBe(415);
    const bad = await req(`/api/apptasks/${t.id}/reply-photo?replyTo=--x`, { method: "POST", body: jpeg });
    expect(bad.status).toBe(400);
    expect(fb.calls.length).toBe(n);
    fb.failWith("beeper 失敗");
    const ng = await req(`/api/apptasks/${t.id}/reply-photo`, { method: "POST", body: jpeg });
    expect(ng.status).toBe(502);
    expect(tasks.get(t.id)!.status).toBe("todo");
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

describe("返信先を指して送る（長押しの返信）", () => {
  test("replyTo があれば、コマンドに --reply-to で渡る。無ければ付けない", async () => {
    const { post, beeperTask, fb } = setup();
    const t = beeperTask();
    expect((await post(`/api/apptasks/${t.id}/reply`, { text: "はい", replyTo: "$ev1:beeper.local" })).status).toBe(200);
    expect((await post(`/api/apptasks/${t.id}/reply`, { text: "ふつう" })).status).toBe(200);
    expect(fb.calls.map((c) => c.args)).toEqual([["send", "120", "--reply-to", "$ev1:beeper.local"], ["send", "120"]]);
  });
  test("形の違う replyTo は送らない", async () => {
    const { post, beeperTask, fb } = setup();
    const t = beeperTask();
    for (const replyTo of ["-x", "a b", 5, "x".repeat(121)]) expect((await post(`/api/apptasks/${t.id}/reply`, { text: "はい", replyTo })).status).toBe(400);
    expect(fb.calls).toEqual([]);
  });
});

describe("リアクション（絵文字）の送信", () => {
  test("done つきで付けたら完了にする。外すとき・done なし・送れなかったときは完了にしない", async () => {
    const { post, beeperTask, fb, tasks } = setup();
    const a = beeperTask();
    expect((await post(`/api/apptasks/${a.id}/react`, { msgId: "1", emoji: "👍", on: true })).status).toBe(200);
    expect(tasks.get(a.id)!.status).toBe("todo");
    expect((await post(`/api/apptasks/${a.id}/react`, { msgId: "1", emoji: "👍", on: false, done: true })).status).toBe(200);
    expect(tasks.get(a.id)!.status).toBe("todo");
    fb.failWith("beeper 失敗");
    expect((await post(`/api/apptasks/${a.id}/react`, { msgId: "1", emoji: "👍", on: true, done: true })).status).not.toBe(200);
    expect(tasks.get(a.id)!.status).toBe("todo");
    fb.failWith(null);
    expect((await post(`/api/apptasks/${a.id}/react`, { msgId: "1", emoji: "👍", on: true, done: true })).status).toBe(200);
    expect(tasks.get(a.id)!.status).toBe("done");
    expect(tasks.events(a.id).some((e) => e.kind === "comment" && e.text.includes("リアクション 👍"))).toBe(true);
  });

  test("付ける・外す: 返信先のチャットの、その発言に、押した絵文字だけをコマンドへ渡す", async () => {
    const { post, beeperTask, fb } = setup();
    const t = beeperTask();
    expect((await post(`/api/apptasks/${t.id}/react`, { msgId: "$ev1:beeper.local", emoji: "👍", on: true })).status).toBe(200);
    expect((await post(`/api/apptasks/${t.id}/react`, { msgId: "$ev1:beeper.local", emoji: "👍", on: false })).status).toBe(200);
    expect(fb.calls.map((c) => c.args)).toEqual([
      ["react", "120", "$ev1:beeper.local", "👍"],
      ["unreact", "120", "$ev1:beeper.local", "👍"],
    ]);
  });
  test("形の違う発言 ID・絵文字・欠けた入力・返信先の無いタスクは送らない。失敗は失敗として返す", async () => {
    const { post, beeperTask, fb } = setup();
    const t = beeperTask();
    for (const b of [{ msgId: "-x", emoji: "👍", on: true }, { msgId: "a b", emoji: "👍", on: true }, { msgId: "1", emoji: "", on: true }, { msgId: "1", emoji: "a b", on: true }, { msgId: "1", emoji: "👍".repeat(17), on: true }, { msgId: "1", emoji: "👍" }, { emoji: "👍", on: true }])
      expect((await post(`/api/apptasks/${t.id}/react`, b)).status).toBe(400);
    expect((await post(`/api/apptasks/${beeperTask("multi:a:b").id}/react`, { msgId: "1", emoji: "👍", on: true })).status).toBe(404);
    expect(fb.calls).toEqual([]);
    fb.failWith("beeper 失敗: このチャットにはリアクションできない");
    const r = await post(`/api/apptasks/${t.id}/react`, { msgId: "1", emoji: "👍", on: true });
    expect(r.status).toBe(502);
    expect(((await r.json()) as { error: string }).error).toContain("リアクションできない");
  });
  test("1分に30回を超えると止める。VPS 自身・別人・127.0.0.1・エージェントのトークンからは届かない", async () => {
    const { post, beeperTask, fb, app } = setup();
    const t = beeperTask();
    for (let i = 0; i < 30; i++) expect((await post(`/api/apptasks/${t.id}/react`, { msgId: `m${i}`, emoji: "👍", on: true })).status).toBe(200);
    expect((await post(`/api/apptasks/${t.id}/react`, { msgId: "m31", emoji: "👍", on: true })).status).toBe(429);
    expect(fb.calls.length).toBe(30);
    for (const h of [{ ...VPS, ...ME }, { ...PHONE, "Tailscale-User-Login": "x@example.com" }]) {
      const r = await post(`/api/apptasks/${t.id}/react`, { msgId: "1", emoji: "👍", on: true }, h);
      expect(r.status).toBe(403);
    }
    const viaLocal = await post(`/api/apptasks/${t.id}/react`, { msgId: "1", emoji: "👍", on: true }, { ...PHONE, ...ME }, {});
    expect(viaLocal.status).toBe(403);
    const tok = await app.request(`/api/apptasks/${t.id}/react`, { method: "POST", body: JSON.stringify({ msgId: "1", emoji: "👍", on: true }), headers: { "Content-Type": "application/json", Authorization: "Bearer tok-aki" } });
    expect([401, 403]).toContain(tok.status);
    expect(fb.calls.length).toBe(30);
  });
});

describe("添付", () => {
  const get = (req: ReturnType<typeof setup>["req"], id: number, msg: string, idx = 0, headers: Record<string, string> = {}) => req(`/api/apptasks/${id}/media/${msg}/${idx}`, { headers });

  test("画像を返す。種類は中身で決め、nosniff・CSP sandbox・キャッシュ付き。コマンドには添付の番号だけを渡す", async () => {
    const { req, beeperTask, fb } = setup();
    const t = beeperTask();
    const r = await get(req, t.id, "100", 2);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/jpeg");
    expect(r.headers.get("content-disposition")).toStartWith("inline;");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("content-security-policy")).toContain("sandbox");
    expect(r.headers.get("cache-control")).toContain("immutable");
    expect((await r.arrayBuffer()).byteLength).toBe(44);
    expect(fb.calls[0].args).toEqual(["media", "120", "100", "2"]);
  });

  test("同じ添付はコマンドを2回呼ばない（キャッシュ）", async () => {
    const { req, beeperTask, fb } = setup();
    const t = beeperTask();
    await get(req, t.id, "100");
    await get(req, t.id, "100");
    await Promise.all([get(req, t.id, "101"), get(req, t.id, "101")]);
    expect(fb.calls.filter((c) => c.args[0] === "media").length).toBe(2);
  });

  test("Beeper が画像と言っても、中身が HTML なら画面に出さない（attachment）", async () => {
    const { req, beeperTask } = setup();
    const r = await get(req, beeperTask().id, "html");
    expect(r.headers.get("content-type")).toBe("application/octet-stream");
    expect(r.headers.get("content-disposition")).toStartWith("attachment;");
  });

  test("Range: 部分を 206 で返す。範囲外は 416", async () => {
    const { req, beeperTask } = setup();
    const t = beeperTask();
    const r = await get(req, t.id, "100", 0, { Range: "bytes=4-9" });
    expect(r.status).toBe(206);
    expect(r.headers.get("content-range")).toBe("bytes 4-9/44");
    expect(Array.from(new Uint8Array(await r.arrayBuffer()))).toEqual([0, 1, 2, 3, 4, 5]);
    expect((await get(req, t.id, "100", 0, { Range: "bytes=999-" })).status).toBe(416);
  });

  test("見つからない・形が不正・返信先が決まらない・beeper でないタスクは取らない", async () => {
    const { req, beeperTask, fb } = setup();
    const t = beeperTask();
    expect((await get(req, t.id, "gone")).status).toBe(502);
    fb.calls.length = 0;
    expect((await get(req, t.id, "a;b")).status).toBe(400);
    expect((await get(req, t.id, "100", 1000)).status).toBe(400);
    expect((await get(req, t.id, "100", -1)).status).toBe(400);
    expect((await get(req, beeperTask("multi:a:b").id, "100")).status).toBe(404);
    expect((await get(req, beeperTask("120:1", "mail").id, "100")).status).toBe(404);
    expect(fb.calls).toEqual([]);
  });

  test("VPS 自身・別人・127.0.0.1 からは取れない", async () => {
    const { req, beeperTask, fb } = setup();
    const t = beeperTask();
    const u = `/api/apptasks/${t.id}/media/100/0`;
    expect((await req(u, {}, { ...ME, ...VPS })).status).toBe(403);
    expect((await req(u, {}, { ...PHONE, "Tailscale-User-Login": "x@example.com" })).status).toBe(403);
    expect((await req(u, {}, { ...ME, ...PHONE }, {})).status).toBe(403);
    expect(fb.calls).toEqual([]);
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

  test("エージェントは案を読み、足し・書き換え・取り下げができる（task_get の replyDraft と mode）", async () => {
    const { mcp, beeperTask, replies } = setup();
    const t = beeperTask();
    const none = await mcp("task_get", { id: t.ref });
    expect(JSON.parse(none.result?.content?.[0]?.text ?? "{}").replyDraft).toBeNull();
    await mcp("reply_draft", { id: t.ref, text: "承知しました。" });
    await mcp("reply_draft", { id: t.ref, mode: "append", text: "1/10で大丈夫です" });
    expect(replies.get(t.id)?.text).toBe("承知しました。\n1/10で大丈夫です");
    const got = await mcp("task_get", { id: t.ref });
    expect(JSON.parse(got.result?.content?.[0]?.text ?? "{}").replyDraft).toMatchObject({ text: "承知しました。\n1/10で大丈夫です", author: "aki" });
    await mcp("reply_draft", { id: t.ref, mode: "replace", find: "1/10", text: "1/11" });
    expect(replies.get(t.id)?.text).toBe("承知しました。\n1/11で大丈夫です");
    // 無い文を指すと断り、案は変わらない。find が空でも断る
    expect((await mcp("reply_draft", { id: t.ref, mode: "replace", find: "存在しない", text: "x" })).result?.isError).toBe(true);
    expect((await mcp("reply_draft", { id: t.ref, mode: "replace", text: "x" })).result?.isError).toBe(true);
    expect((await mcp("reply_draft", { id: t.ref, mode: "nope", text: "x" })).result?.isError).toBe(true);
    expect(replies.get(t.id)?.text).toBe("承知しました。\n1/11で大丈夫です");
    await mcp("reply_draft", { id: t.ref, mode: "clear" });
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
