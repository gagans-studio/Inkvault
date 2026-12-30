// 写真の添付（画面側）: 縮めて、サーバーへ入れて、本文に入れる Markdown を返す。
// 撮った写真は大きい（数MB・HEIC のことも）ので、長辺 2048px の JPEG にしてから送る。GIF は動きを残すためそのまま（5MB まで）。

export const MAX_SIDE = 2048;
export const MAX_BYTES = 5 * 1024 * 1024;

/** 縮めたあとの大きさ（長辺が上限を超えるときだけ縮める） */
export function fitSize(w: number, h: number, max = MAX_SIDE): { width: number; height: number } {
  const s = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

/** 本文に入れる写真の Markdown（名前の中の ] などは落とす） */
export function imageMarkdown(url: string, name: string): string {
  const alt = name.replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[\[\]()\r\n]/g, " ").trim().slice(0, 60);
  return `![${alt}](${url})`;
}

/** 写真を送れる大きさ・形にする。読めない形（ブラウザが開けない HEIC など）は Error */
export async function shrinkImage(file: File): Promise<Blob> {
  if (file.type === "image/gif" && file.size <= MAX_BYTES) return file;
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("この写真の形式は読めません");
  }
  try {
    const { width, height } = fitSize(bmp.width, bmp.height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("写真を縮められません");
    ctx.drawImage(bmp, 0, 0, width, height);
    for (const q of [0.86, 0.7, 0.5]) {
      const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", q));
      if (blob && blob.size <= MAX_BYTES) return blob;
    }
    throw new Error("写真が大きすぎます");
  } finally {
    bmp.close();
  }
}

/** サーバーに入れる。返すのは id と、サーバー上の URL */
export async function postAttachment(body: Blob | Uint8Array, kind: string, owner: string, name: string): Promise<{ id: string; url: string }> {
  const r = await fetch(`/api/attachments?kind=${encodeURIComponent(kind)}&owner=${encodeURIComponent(owner)}&name=${encodeURIComponent(name)}`, { method: "POST", body: body as BodyInit });
  const j = (await r.json().catch(() => null)) as { ok?: boolean; id?: string; url?: string; error?: string } | null;
  if (!r.ok || !j?.url || !j.id) throw new Error(j?.error ?? "写真を入れられませんでした");
  return { id: j.id, url: j.url };
}

export const photoName = (file: File) => (file.name && /\.[A-Za-z0-9]{1,5}$/.test(file.name) ? file.name : `${file.name || "photo"}.jpg`);

/** 縮めて入れる。返すのは本文に入れる Markdown */
export async function uploadImage(file: File, kind: string, owner: string): Promise<string> {
  const blob = await shrinkImage(file);
  const { url } = await postAttachment(blob, kind, owner, photoName(file));
  return imageMarkdown(url, file.name || "写真");
}

/** 貼り付け・ドロップ・選択で来たもののうち、写真だけ */
export function imageFiles(list: FileList | File[] | null | undefined): File[] {
  return [...(list ?? [])].filter((f) => f.type.startsWith("image/"));
}
