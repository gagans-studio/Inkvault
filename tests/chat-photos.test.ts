import { describe, expect, test } from "bun:test";
import { buildInput, MAX_PHOTOS, photoIds } from "../src/server/chat-photos";
import { textOfContent } from "../src/shared/task-chat";
import { plainPhotos, splitPhotos } from "../src/web/chat-photos";

const A = "a".repeat(24);
const B = "b".repeat(24);
const md = (id: string) => `![写真](/api/attachments/${id})`;
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

describe("発言の写真を agent の入力にする", () => {
  test("写真が無ければ文字列のまま", async () => {
    expect(await buildInput("こんにちは", async () => null)).toBe("こんにちは");
    expect(await buildInput(`${md(A)}`, undefined)).toBe(md(A));
  });
  test("写真は本文を残したまま image_url（data URL）で付く。同じ写真は1枚", async () => {
    const out = await buildInput(`見て\n${md(A)}\n${md(A)}\n${md(B)}`, async () => ({ mime: "image/jpeg", data: jpeg }));
    expect(Array.isArray(out)).toBe(true);
    const parts = out as { type: string; text?: string; image_url?: { url: string } }[];
    expect(parts[0]).toMatchObject({ type: "text" });
    expect(parts[0].text).toContain("見て");
    expect(parts.slice(1).map((p) => p.type)).toEqual(["image_url", "image_url"]);
    expect(parts[1].image_url?.url).toBe(`data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}`);
  });
  test("消えた写真は付けない（文字だけ届く）", async () => {
    expect(await buildInput(md(A), async () => null)).toBe(md(A));
  });
  test("多すぎる・大きすぎるときは送らずに知らせる", async () => {
    const many = Array.from({ length: MAX_PHOTOS + 1 }, (_, i) => md(String(i).repeat(24))).join("\n");
    await expect(buildInput(many, async () => ({ mime: "image/png", data: jpeg }))).rejects.toThrow("枚まで");
    await expect(buildInput(`${md(A)}${md(B)}`, async () => ({ mime: "image/png", data: new Uint8Array(4 * 1024 * 1024) }))).rejects.toThrow("大きすぎ");
  });
  test("他の場所の URL・長さの違う ID は写真にしない", () => {
    expect(photoIds("![x](https://example.com/a.png) ![y](/api/attachments/abc) ![z](/api/other/" + A + ")")).toEqual([]);
  });
});

describe("履歴と画面の写真", () => {
  test("履歴: 本文に写真の場所があれば「[画像]」は足さない。無ければ従来どおり", () => {
    const img = { type: "image_url", image_url: { url: "data:image/jpeg;base64,xx" } };
    expect(textOfContent([{ type: "text", text: `見て\n${md(A)}` }, img])).toBe(`見て\n${md(A)}`);
    expect(textOfContent([{ type: "text", text: "見て" }, img])).toBe("見て\n[画像]");
  });
  test("文字と写真に分ける", () => {
    expect(splitPhotos(`見て\n${md(A)}\n続き`)).toEqual([
      { kind: "text", text: "見て" },
      { kind: "photo", src: `/api/attachments/${A}`, alt: "写真" },
      { kind: "text", text: "続き" },
    ]);
    expect(splitPhotos("文字だけ")).toEqual([{ kind: "text", text: "文字だけ" }]);
    expect(plainPhotos(`a ${md(A)} b`)).toBe("a [写真] b");
  });
});
