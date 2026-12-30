import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentOps } from "../src/server/agent-ops";
import { AgentTokenStore } from "../src/server/agent-tokens";
import { createApp } from "../src/server/app";
import { tailscaleEnv } from "../src/server/auth";
import { config as base } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { AttachmentStore } from "../src/server/attachments";
import { MailClient, mailTargetOf } from "../src/server/mail";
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
  const att = new AttachmentStore(store.db, join(mkdtempSync(join(tmpdir(), "mr-")), "a"));
  const ops = new AgentOps(memos, tasks, () => {}, null, null, null, replies);
  const app = createApp(config, new Hub(config, store, null), store, ".", { memos, tasks, replies, attachments: att, mail: fm.client, agentRun: (op, a, w) => ops.run(op, a, w) });
  const req = (path: string, init: RequestInit = {}, headers: Record<string, string> = { ...PHONE, ...ME }) =>
    app.request(path, { ...init, headers: { "Content-Type": "application/json", ...headers, ...(init.headers as object) } }, tailscaleEnv());
  const post = (path: string, body: unknown, headers?: Record<string, string>) => req(path, { method: "POST", body: JSON.stringify(body) }, headers);
  const mcp = async (name: string, args: unknown) => {
    const r = await app.request("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }), headers: { "Content-Type": "application/json", Authorization: "Bearer tok-aki" } });
    return (await r.json()) as { result?: { content: { text: string }[]; isError: boolean } };
  };
  const mailTask = (key = "personal:11045", source = "mail") => tasks.upsert({ source, key, title: "請求書の件", body: "" }, "hermes/default").task;
  return { tasks, replies, fm, req, post, mcp, mailTask, att };
}

describe("メールの返信先の決め方", () => {
  test("<アカウント名>:<メールの番号>（mail: 付きも）だけ決める", () => {
    expect(mailTargetOf({ source: "mail", sourceKey: "personal:11045" })).toEqual({ account: "personal", id: "11045" });
    expect(mailTargetOf({ source: "mail", sourceKey: "mail:gagans:7" })).toEqual({ account: "gagans", id: "7" });
  });
  test("Gmail のスレッド ID だけ・形が違う・mail でないものは決めない（推測で送らない）", () => {
    for (const k of ["18c5a1b2c3d4e5f6", "personal", "personal:abc", "Per:1", "-a:1", "personal:1:2", ""]) expect(mailTargetOf({ source: "mail", sourceKey: k })).toBeNull();
    expect(mailTargetOf({ source: "mail", sourceKey: null })).toBeNull();
    expect(mailTargetOf({ source: "beeper", sourceKey: "personal:1" })).toBeNull();
  });
});

describe("メールの返信欄", () => {
  test("元のメールを1通のやり取りとして出す", async () => {
    const { req, mailTask, fm } = setup();
    const v = (await (await req(`/api/apptasks/${mailTask().id}/reply`)).json()) as { enabled: boolean; title: string; network: string; messages: { sender: string; text: string; mine: boolean }[] };
    expect(v.enabled).toBe(true);
    expect(v.title).toBe("請求書の件");
    expect(v.network).toBe("メール（personal）");
    expect(v.messages[0]).toMatchObject({ sender: "田中 <t@example.jp>", mine: false });
    expect(v.messages[0].text).toContain("確認お願いします");
    expect(fm.calls[0].args).toEqual(["show", "personal", "11045"]);
  });

  test("返信先が決まらないメールタスクは、理由つきで無効", async () => {
    const { req, mailTask, fm } = setup();
    const v = (await (await req(`/api/apptasks/${mailTask("18c5a1b2c3d4e5f6").id}/reply`)).json()) as { enabled: boolean; reason: string };
    expect(v.enabled).toBe(false);
    expect(v.reason).toContain("アカウント名");
    expect(fm.calls).toHaveLength(0);
  });

  test("送る: 受け取ったアカウントとメールを指定して送り、記録に残して下書きを片づける", async () => {
    const { post, mailTask, fm, tasks, replies } = setup();
    const t = mailTask("gagans:77");
    replies.set(t.id, "案", "hermes/default");
    const r = await post(`/api/apptasks/${t.id}/reply`, { text: " ありがとうございます。 \n", done: true });
    expect(r.status).toBe(200);
    expect(fm.calls.at(-1)).toEqual({ args: ["send", "gagans", "77"], stdin: "ありがとうございます。" });
    expect(replies.get(t.id)).toBeNull();
    expect(tasks.events(t.id).some((e) => e.text.includes("メールに返信を送った（me@example.com から）"))).toBe(true);
    expect(tasks.get(t.id)?.status).toBe("done");
  });

  test("写真つきの返信: 入れておいた写真（mail）だけ、本文と一緒にコマンドへ。記録に枚数を残す", async () => {
    const { post, mailTask, fm, tasks, att } = setup();
    const t = mailTask("gagans:77");
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 30 }, (_, i) => i)]);
    const a = await att.save({ kind: "mail", owner: String(t.id), name: "a.jpg", data: jpeg, by: "app" });
    const r = await post(`/api/apptasks/${t.id}/reply`, { text: "写真です", photos: [a.id] });
    expect(r.status).toBe(200);
    const c = fm.calls.at(-1)!;
    expect(c.args).toEqual(["sendfiles", "gagans", "77"]);
    expect(c.stdin.split("\n")[0]).toBe(JSON.stringify({ body: "写真です", files: [{ name: "a.jpg", size: jpeg.length }] }));
    expect(tasks.events(t.id).some((e) => e.text.includes("写真 1 枚付き"))).toBe(true);
    // 別の置き場所の写真・消えた写真・多すぎ・形の違う指定は、送らずに断る
    const n = fm.calls.length;
    const other = await att.save({ kind: "task", owner: "1", name: "b.jpg", data: jpeg, by: "app" });
    for (const photos of [[other.id], ["0".repeat(24)], [a.id, a.id, a.id, a.id], ["../x"], "abc"]) {
      expect((await post(`/api/apptasks/${t.id}/reply`, { text: "x", photos })).status).toBe(400);
    }
    expect(fm.calls.length).toBe(n);
    // 写真なしは、従来どおり send
    await post(`/api/apptasks/${t.id}/reply`, { text: "文だけ" });
    expect(fm.calls.at(-1)!.args[0]).toBe("send");
  });

  test("送れない: 空・長すぎ・返信先不明・VPS の中（エージェント）から", async () => {
    const { post, mailTask, fm } = setup();
    const t = mailTask();
    expect((await post(`/api/apptasks/${t.id}/reply`, { text: "  " })).status).toBe(400);
    expect((await post(`/api/apptasks/${t.id}/reply`, { text: "あ".repeat(20001) })).status).toBe(400);
    expect((await post(`/api/apptasks/${mailTask("zzz").id}/reply`, { text: "x" })).status).toBe(404);
    expect((await post(`/api/apptasks/${t.id}/reply`, { text: "x" }, { ...VPS, ...ME })).status).toBe(403);
    expect(fm.calls.filter((c) => c.args[0] === "send")).toHaveLength(0);
  });

  test("コマンドの失敗は 502 で理由を返し、記録は残さない", async () => {
    const { post, mailTask, fm, tasks } = setup();
    const t = mailTask();
    fm.failWith("himalaya 失敗: smtp");
    const r = await post(`/api/apptasks/${t.id}/reply`, { text: "x" });
    expect(r.status).toBe(502);
    expect(((await r.json()) as { error: string }).error).toContain("smtp");
    expect(tasks.events(t.id).some((e) => e.text.includes("返信を送った"))).toBe(false);
  });

  test("エージェントは下書きまで。メールの送信の道は MCP に無い", async () => {
    const { mcp, mailTask, replies, fm } = setup();
    const t = mailTask();
    const ok = await mcp("reply_draft", { id: t.id, text: "お世話になっております。" });
    expect(ok.result?.isError).toBeFalsy();
    expect(replies.get(t.id)?.text).toBe("お世話になっております。");
    expect(fm.calls.filter((c) => c.args[0] === "send")).toHaveLength(0);
  });
});
