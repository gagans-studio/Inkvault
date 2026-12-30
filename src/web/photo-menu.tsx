// 写真の長押し（PC は右クリック）メニュー: ダウンロード・別のタブで開く。chat の添付・本文の写真・agent の会話の写真で共通。
import { useEffect, useState, useSyncExternalStore } from "react";
import { Sheet, SheetCard, TileButton, Tiles } from "./sheet";
import { toast, useLongPress } from "./touch";

type Photo = { src: string; name: string };
let current: Photo | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const fn of listeners) fn();
};

export function openPhotoMenu(p: Photo): void {
  current = p;
  emit();
}
const close = () => {
  current = null;
  emit();
};

/** 写真にかける長押し。返すものを <img> か、それを包む要素にそのまま広げる（長押しのあとのタップでリンクが開かないようにもする） */
export function usePhotoPress(src: string, name: string) {
  return useLongPress(() => openPhotoMenu({ src, name }));
}

/** ダウンロードするときのファイル名（名前に拡張子が無ければ、種類から付ける） */
export function downloadName(name: string, mime: string): string {
  const base = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim().slice(0, 100) || "photo";
  if (/\.[A-Za-z0-9]{2,5}$/.test(base)) return base;
  const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif" } as Record<string, string>)[mime] ?? "jpg";
  return `${base}.${ext}`;
}

async function download(p: Photo): Promise<void> {
  // 同じアプリの写真は、取ってから名前をつけて保存する。ほかのサイトの写真は取れないことがあるので、開くだけにする
  const r = await fetch(p.src, { credentials: "same-origin" });
  if (!r.ok) throw new Error(`写真を取れませんでした（${r.status}）`);
  const blob = await r.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = downloadName(p.name, blob.type);
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function PhotoMenu() {
  const o = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => current,
  );
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!o) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    addEventListener("keydown", key);
    addEventListener("hashchange", close);
    return () => {
      removeEventListener("keydown", key);
      removeEventListener("hashchange", close);
    };
  }, [o]);
  if (!o) return null;
  return (
    <Sheet label="写真のメニュー" onClose={close}>
      <SheetCard>
        <div className="flex justify-center bg-chip/50 px-4 pb-2 pt-4">
          <img src={o.src} alt={o.name} referrerPolicy="no-referrer" className="max-h-[38vh] max-w-full rounded-lg object-contain" />
        </div>
        <Tiles>
          <TileButton
            icon="download"
            label={busy ? "保存中…" : "ダウンロード"}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              download(o)
                .then(() => {
                  toast("写真を保存した");
                  close();
                })
                .catch((e) => {
                  toast(e instanceof Error && !/Failed to fetch|NetworkError/.test(e.message) ? e.message : "この写真は保存できません。別のタブで開いて、長押しで保存してください", "error");
                })
                .finally(() => setBusy(false));
            }}
          />
          <TileButton icon="external" label="別のタブで開く" onClick={() => {
            window.open(o.src, "_blank", "noopener,noreferrer");
            close();
          }} />
        </Tiles>
      </SheetCard>
    </Sheet>
  );
}
