import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { AttachmentStore, MAX_ATTACHMENT } from "../src/server/attachments";
import { attachmentsRoutes } from "../src/server/routes/attachments";
import { fitSize, imageMarkdown, imageFiles } from "../src/web/attach";

const dir = mkdtempSync(join(tmpdir(), "att-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const jpeg = (n = 64) => {
  const b = new Uint8Array(n);
  b.set([0xff, 0xd8, 0xff, 0xe0]);
  return b;
};
const png = () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);

function setup() {
  const store = new AttachmentStore(new Database(":memory:"), join(dir, String(Math.random())));
  const app = new Hono();
  attachmentsRoutes({ app, attachments: store } as never);
  return { store, app };
}

describe("添付の保存", () => {
  test("画像だけ入る。種類は中身で決め、言ってきた種類は信じない", async () => {
    const { store } = setup();
    const a = await store.save({ kind: "task", owner: "12", name: "a.jpg", data: jpeg(), by: "app" });
    expect(a.mime).toBe("image/jpeg");
    expect((await store.save({ kind: "memo", owner: "new", name: "b.png", data: png(), by: "app" })).mime).toBe("image/png");
    await expect(store.save({ kind: "task", owner: "1", name: "x.jpg", data: new TextEncoder().encode("<svg onload=alert(1)></svg>   "), by: "app" })).rejects.toMatchObject({ status: 415 });
    await expect(store.save({ kind: "task", owner: "1", name: "x", data: new Uint8Array(0), by: "app" })).rejects.toMatchObject({ status: 400 });
    await expect(store.save({ kind: "task", owner: "1", name: "x", data: jpeg(MAX_ATTACHMENT + 1), by: "app" })).rejects.toMatchObject({ status: 413 });
    await expect(store.save({ kind: "../x", owner: "1", name: "x", data: jpeg(), by: "app" })).rejects.toMatchObject({ status: 400 });
  });

  test("読み出し・一覧・不正な ID", async () => {
    const { store } = setup();
    const a = await store.save({ kind: "task", owner: "7", name: "写真 1.jpg", data: jpeg(100), by: "app" });
    const r = await store.read(a.id);
    expect(r?.data.length).toBe(100);
    expect(store.list("task", "7").map((x) => x.id)).toEqual([a.id]);
    expect(store.list("task", "8")).toEqual([]);
    expect(store.get("../etc/passwd")).toBeNull();
    expect(await store.read("0".repeat(24))).toBeNull();
    expect(store.total()).toBe(100);
  });
});

describe("添付のルート", () => {
  test("入れて、見られる。見る側は inline・nosniff・sandbox で、長く覚えてよい", async () => {
    const { app } = setup();
    const up = await app.request("/api/attachments?kind=task&owner=3&name=a.jpg", { method: "POST", body: jpeg(), headers: { "content-type": "image/jpeg" } });
    expect(up.status).toBe(200);
    const j = (await up.json()) as { ok: boolean; url: string; mime: string };
    expect(j.mime).toBe("image/jpeg");
    expect(j.url).toMatch(/^\/api\/attachments\/[0-9a-f]{24}$/);
    const got = await app.request(j.url);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/jpeg");
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");
    expect(got.headers.get("content-security-policy")).toContain("sandbox");
    expect(got.headers.get("content-disposition")).toStartWith("inline");
    expect((await app.request("/api/attachments/" + "a".repeat(24))).status).toBe(404);
    const bad = await app.request("/api/attachments?kind=task&owner=3&name=a.html", { method: "POST", body: "<html>hello world</html>" });
    expect(bad.status).toBe(415);
  });
});

describe("画面側の部品", () => {
  test("縮める大きさ: 長辺が上限を超えるときだけ、縦横比を保って縮める", () => {
    expect(fitSize(4000, 3000)).toEqual({ width: 2048, height: 1536 });
    expect(fitSize(3000, 4000)).toEqual({ width: 1536, height: 2048 });
    expect(fitSize(800, 600)).toEqual({ width: 800, height: 600 });
  });
  test("本文に入れる Markdown（名前の記号は落とす）", () => {
    expect(imageMarkdown("/api/attachments/abc", "IMG_0001.jpg")).toBe("![IMG_0001](/api/attachments/abc)");
    expect(imageMarkdown("/api/attachments/abc", "a](x)[b.png")).toBe("![a  x  b](/api/attachments/abc)");
  });
  test("写真だけを選ぶ", () => {
    const f = (type: string) => ({ type }) as File;
    expect(imageFiles([f("image/png"), f("text/plain"), f("image/heic")])).toHaveLength(2);
    expect(imageFiles(null)).toEqual([]);
  });
});
