import { describe, expect, test } from "bun:test";
import { parseRange, safeMedia, safeName, sniff } from "../src/server/media";

const bytes = (...n: (number | string)[]) => Uint8Array.from(n.flatMap((v) => (typeof v === "string" ? [...v].map((c) => c.charCodeAt(0)) : [v])));
const pad = (b: Uint8Array) => Uint8Array.from([...b, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

describe("添付の種類は中身で決める", () => {
  test("画像・動画・音声", () => {
    expect(sniff(pad(bytes(0xff, 0xd8, 0xff, 0xe0)))).toBe("image/jpeg");
    expect(sniff(pad(bytes(0x89, "PNG\r\n")))).toBe("image/png");
    expect(sniff(pad(bytes("GIF89a")))).toBe("image/gif");
    expect(sniff(pad(bytes("RIFF", 0, 0, 0, 0, "WEBP")))).toBe("image/webp");
    expect(sniff(pad(bytes(0, 0, 0, 0x18, "ftypmp42")))).toBe("video/mp4");
    expect(sniff(pad(bytes(0, 0, 0, 0x14, "ftypqt  ")))).toBe("video/quicktime");
    expect(sniff(pad(bytes(0, 0, 0, 0x14, "ftypM4A ")))).toBe("audio/mp4");
    expect(sniff(pad(bytes(0x1a, 0x45, 0xdf, 0xa3)))).toBe("video/webm");
    expect(sniff(pad(bytes("OggS")))).toBe("audio/ogg");
    expect(sniff(pad(bytes("ID3")))).toBe("audio/mpeg");
  });
  test("SVG・HTML・PDF・HEIC・短すぎるものは分からない（= ダウンロード扱い）", () => {
    for (const s of ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "<!doctype html><script>x</script>", "%PDF-1.7 aaaaaaaa"]) expect(sniff(new TextEncoder().encode(s))).toBeNull();
    expect(sniff(pad(bytes(0, 0, 0, 0x18, "ftypheic")))).toBeNull();
    expect(sniff(bytes(0xff, 0xd8))).toBeNull();
  });
  test("Beeper の言う種類（image/jpeg）が嘘でも、中身が HTML なら attachment の octet-stream", () => {
    const html = new TextEncoder().encode("<html><script>alert(1)</script></html>");
    const s = safeMedia(html, "image/jpeg", "evil.jpg");
    expect(s.mime).toBe("application/octet-stream");
    expect(s.disposition.startsWith("attachment;")).toBe(true);
    expect(safeMedia(pad(bytes(0xff, 0xd8, 0xff)), "text/html", "a.jpg")).toMatchObject({ mime: "image/jpeg" });
  });
  test("ファイル名: 引用符・改行・パス・先頭の点を落とす。日本語は filename* で", () => {
    expect(safeName('a"b\r\nc/../d')).toBe("a_b__c_.._d");
    expect(safeName("..hidden")).toBe("hidden");
    expect(safeName("")).toBe("file");
    const d = safeMedia(pad(bytes("OggS")), "", "録音.ogg").disposition;
    expect(d).toContain("filename*=UTF-8''%E9%8C%B2%E9%9F%B3.ogg");
    expect(d).not.toMatch(/[\r\n]/);
  });
});

describe("Range（動画の再生）", () => {
  test("通常・末尾まで・後ろから・範囲外・指定なし", () => {
    expect(parseRange("bytes=0-99", 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRange("bytes=500-", 1000)).toEqual({ start: 500, end: 999 });
    expect(parseRange("bytes=900-5000", 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange("bytes=-100", 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange("bytes=-5000", 1000)).toEqual({ start: 0, end: 999 });
    expect(parseRange("bytes=1000-", 1000)).toBe("bad");
    expect(parseRange("bytes=5-1", 1000)).toBe("bad");
    expect(parseRange("bytes=-0", 1000)).toBe("bad");
    expect(parseRange("bytes=-", 1000)).toBe("bad");
    expect(parseRange(undefined, 1000)).toBeNull();
    expect(parseRange("items=0-1", 1000)).toBeNull();
  });
});
