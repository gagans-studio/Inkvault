// vault の写真: 縮めて、端末の中で暗号化してから入れる（サーバーには暗号文だけ）。本文には ![名前](vphoto:<id>) と書く。
// 見るときは、暗号文を取って、鍵（ロックを開けたとき）で開き、Blob の URL にして出す。鍵を閉じたら Blob の URL も捨てる。
import { imageMarkdown, photoName, postAttachment, shrinkImage } from "./attach";
import * as vault from "./memo-vault";

export const VPHOTO = /^vphoto:([0-9a-f]{24})$/;

/** 写真の種類（中身の先頭で決める。Blob に付ける） */
export function imageMime(b: Uint8Array): string {
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) return "image/webp";
  return "application/octet-stream";
}

const urls = new Map<string, Promise<string>>();
const dropAll = () => {
  for (const p of urls.values()) void p.then((u) => URL.revokeObjectURL(u), () => {});
  urls.clear();
};
let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  vault.subscribe(() => !vault.isUnlocked() && dropAll());
}

export async function uploadVaultPhoto(file: File, owner: string): Promise<string> {
  if (!vault.isUnlocked()) throw new Error("鍵が閉じています。開いてから写真を入れてください");
  const bytes = new Uint8Array(await (await shrinkImage(file)).arrayBuffer());
  const { id } = await postAttachment(await vault.encryptPhoto(bytes), "vault", owner, `${photoName(file)}.enc`);
  return imageMarkdown(`vphoto:${id}`, file.name || "写真");
}

/** 暗号化された写真を開いて、表示できる URL（Blob）にする。同じ写真は1回だけ開く */
export function vaultPhotoUrl(id: string): Promise<string> {
  wire();
  let p = urls.get(id);
  if (!p) {
    p = (async () => {
      if (!vault.isUnlocked()) throw new Error("鍵が閉じています");
      const r = await fetch(`/api/attachments/${id}`);
      if (!r.ok) throw new Error("写真を取れません");
      const plain = await vault.decryptPhoto(new Uint8Array(await r.arrayBuffer()));
      return URL.createObjectURL(new Blob([plain as BlobPart], { type: imageMime(plain) }));
    })();
    p.catch(() => urls.get(id) === p && urls.delete(id));
    urls.set(id, p);
  }
  return p;
}
