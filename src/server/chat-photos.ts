// agent への発言に付けた写真（本文の ![名前](/api/attachments/<id>)）を、Hermes が読める入力（text + image_url の data URL）にする。
// 本文はそのまま text に残す（履歴を読み直したとき、写真の場所が分かるように）。
export const MAX_PHOTOS = 4;
/** 1回の発言に付けられる写真の合計（base64 で 4/3 倍になり、Hermes 側はリクエスト全体 10MB まで） */
export const MAX_PHOTO_BYTES = 6 * 1024 * 1024;

const REF = /!\[[^\]]*\]\(\/api\/attachments\/([0-9a-f]{24})\)/g;

export function photoIds(text: string): string[] {
  return [...new Set([...text.matchAll(REF)].map((m) => m[1]))];
}

export type InputPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export type PhotoReader = (id: string) => Promise<{ mime: string; data: Uint8Array } | null>;

/** 写真が無ければ文字列のまま。あれば text + image_url。多すぎる・大きすぎるときは Error（送らずに知らせる） */
export async function buildInput(text: string, read: PhotoReader | undefined): Promise<string | InputPart[]> {
  const ids = photoIds(text);
  if (!ids.length || !read) return text;
  if (ids.length > MAX_PHOTOS) throw new Error(`写真は1回に${MAX_PHOTOS}枚までです`);
  const parts: InputPart[] = [{ type: "text", text }];
  let total = 0;
  for (const id of ids) {
    const p = await read(id);
    if (!p) continue; // 消えた写真は付けない（本文の文字だけ届く）
    total += p.data.length;
    if (total > MAX_PHOTO_BYTES) throw new Error("写真が大きすぎます（合計 6MB まで）");
    parts.push({ type: "image_url", image_url: { url: `data:${p.mime};base64,${Buffer.from(p.data).toString("base64")}` } });
  }
  return parts.length === 1 ? text : parts;
}
