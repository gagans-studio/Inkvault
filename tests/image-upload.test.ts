import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentOps } from "../src/server/agent-ops";
import { AgentTokenStore } from "../src/server/agent-tokens";
import { createApp } from "../src/server/app";
import { AttachmentStore } from "../src/server/attachments";
import { config as base } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { MemoStore } from "../src/server/memos";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";
import { splitPhotos } from "../src/web/chat-photos";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const dir = mkdtempSync(join(tmpdir(), "imgup-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

function setup(withStore = true) {
  const config = { ...base, devNoAuth: false, allowedLogins: ["owner@example.com"], tailscaleSelfIps: ["100.64.0.1"] };
  const store = new Store(":memory:");
  new AgentTokenStore(store.db);
  store.db.query("INSERT INTO agent_tokens (name, hash, created_at) VALUES (?, ?, ?)").run("reki", sha("tok"), Date.now());
  const memos = new MemoStore(store.db);
  const tasks = new TaskStore(store.db, "TASK");
  const attachments = new AttachmentStore(store.db, join(dir, String(Math.random())));
  const ops = new AgentOps(memos, tasks, () => {}, null, null, null, null, null, null, withStore ? attachments : null);
  const app = createApp(config, new Hub(config, store, null), store, ".", { memos, tasks, attachments, agentRun: (op, a, w) => ops.run(op, a, w) });
  const mcp = async (name: string, args: unknown) => {
    const r = await app.request("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }), headers: { "Content-Type": "application/json", Authorization: "Bearer tok" } });
    return (await r.json()) as { result?: { content: { text: string }[]; isError: boolean } };
  };
  const task = tasks.upsert({ source: "app", key: "t1", title: "t", body: "" }, "hermes/default").task;
  return { attachments, mcp, task };
}

describe("MCP image_upload（agent が画像を出す）", () => {
  test("画像を預けると、写真として出せる markdown が返り、画面の分け方で写真になる", async () => {
    const { attachments, mcp, task } = setup();
    const r = await mcp("image_upload", { id: task.id, data: `data:image/png;base64,${b64(PNG)}`, name: "案1.png" });
    expect(r.result?.isError).toBe(false);
    const out = JSON.parse(r.result!.content[0].text) as { id: string; markdown: string; mime: string };
    expect(out.mime).toBe("image/png");
    expect(out.markdown).toBe(`![案1.png](/api/attachments/${out.id})`);
    const saved = await attachments.read(out.id);
    expect(saved?.meta).toMatchObject({ kind: "task", owner: String(task.id), createdBy: "reki" });
    expect(saved?.data.length).toBe(PNG.length);
    const segs = splitPhotos(`これが案です\n${out.markdown}`);
    expect(segs.map((s) => s.kind)).toEqual(["text", "photo"]);
  });

  test("画像でないもの・base64 でないもの・空・無いタスクは断る", async () => {
    const { mcp, task } = setup();
    const text = await mcp("image_upload", { id: task.id, data: b64(new TextEncoder().encode("<svg onload=alert(1)></svg>   ")) });
    expect(text.result?.isError).toBe(true);
    expect((await mcp("image_upload", { id: task.id, data: "!!!not base64!!!" })).result?.isError).toBe(true);
    expect((await mcp("image_upload", { id: task.id })).result?.isError).toBe(true);
    expect((await mcp("image_upload", { id: 99999, data: b64(PNG) })).result?.isError).toBe(true);
  });

  test("5MB を超える画像は断る。名前の記号は markdown を壊さない", async () => {
    const { mcp, task } = setup();
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    big.set(PNG);
    const r = await mcp("image_upload", { id: task.id, data: b64(big) });
    expect(r.result?.isError).toBe(true);
    const ok = await mcp("image_upload", { id: task.id, data: b64(PNG), name: "a](x)[b.png" });
    expect(JSON.parse(ok.result!.content[0].text).markdown).toMatch(/^!\[a__x__b\.png\]\(\/api\/attachments\/[0-9a-f]{24}\)$/);
  });

  test("添付の保存先が無い構成では、使えないと答える", async () => {
    const { mcp, task } = setup(false);
    expect((await mcp("image_upload", { id: task.id, data: b64(PNG) })).result?.isError).toBe(true);
  });
});
