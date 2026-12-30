import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { AttachmentStore } from "../src/server/attachments";
import { attachmentsRoutes } from "../src/server/routes/attachments";
import { createKeyring, decryptBytes, encryptBytes } from "../src/shared/memo-crypto";
import { imageMime } from "../src/web/vault-photo";

const jpeg = new Uint8Array(2000).map((_, i) => (i < 4 ? [0xff, 0xd8, 0xff, 0xe0][i] : i % 251));

describe("vault の写真の暗号化", () => {
  test("暗号化して開ける。暗号文は写真に見えない。違う鍵・改ざんでは開けない", async () => {
    const a = await createKeyring("password-one-123");
    const b = await createKeyring("password-two-456");
    const enc = await encryptBytes(a.master, jpeg);
    expect(enc.length).toBe(12 + jpeg.length + 16);
    expect(imageMime(enc)).toBe("application/octet-stream");
    expect(await decryptBytes(a.master, enc)).toEqual(jpeg);
    await expect(decryptBytes(b.master, enc)).rejects.toThrow("写真を開けなかった");
    const bad = enc.slice();
    bad[50] ^= 1;
    await expect(decryptBytes(a.master, bad)).rejects.toThrow("写真を開けなかった");
    await expect(decryptBytes(a.master, new Uint8Array(5))).rejects.toThrow("形が不正");
    // 同じ写真でも、毎回ちがう暗号文（iv が毎回ちがう）
    expect(await encryptBytes(a.master, jpeg)).not.toEqual(enc);
  }, 20000);

  test("写真の種類を中身の先頭で決める", () => {
    expect(imageMime(jpeg)).toBe("image/jpeg");
    expect(imageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe("image/png");
    expect(imageMime(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBe("image/gif");
    expect(imageMime(new Uint8Array([0x52, 0x49, 0x46, 0x46]))).toBe("image/webp");
  });
});

describe("vault の写真（サーバー）", () => {
  const setup = () => {
    const store = new AttachmentStore(new Database(":memory:"), join(mkdtempSync(join(tmpdir(), "vp-")), "a"));
    const app = new Hono();
    attachmentsRoutes({ app, attachments: store } as never);
    return { app, store };
  };
  test("vault の置き場所だけ、暗号文（写真でない中身）を受け付け、ダウンロード扱いで返す", async () => {
    const { app } = setup();
    const cipher = new Uint8Array(100).map((_, i) => (i * 7) % 256);
    const up = await app.request("/api/attachments?kind=vault&owner=3&name=a.jpg.enc", { method: "POST", body: cipher });
    expect(up.status).toBe(200);
    const j = (await up.json()) as { url: string; mime: string };
    expect(j.mime).toBe("application/octet-stream");
    const got = await app.request(j.url);
    expect(got.headers.get("content-type")).toBe("application/octet-stream");
    expect(got.headers.get("content-disposition")).toStartWith("attachment");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(cipher);
    // 短すぎる暗号文・ほかの置き場所での写真でない中身は断る
    expect((await app.request("/api/attachments?kind=vault&owner=3&name=x", { method: "POST", body: new Uint8Array(10) })).status).toBe(400);
    expect((await app.request("/api/attachments?kind=task&owner=3&name=x", { method: "POST", body: cipher })).status).toBe(415);
  });
});
