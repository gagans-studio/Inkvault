// 会話の発言の中の写真（![名前](/api/attachments/<id>)）を、文字と写真に分けて出す。写真は長押し（PC は右クリック）でダウンロード。
import { useState, type ReactNode } from "react";
import { usePhotoPress } from "./photo-menu";

const REF = /!\[([^\]]*)\]\((\/api\/attachments\/[0-9a-f]{24})\)/g;

export type Seg = { kind: "text"; text: string } | { kind: "photo"; src: string; alt: string };

export function splitPhotos(text: string): Seg[] {
  const out: Seg[] = [];
  let at = 0;
  for (const m of text.matchAll(REF)) {
    const i = m.index ?? 0;
    const before = text.slice(at, i).replace(/^\n+|\n+$/g, "");
    if (before) out.push({ kind: "text", text: before });
    out.push({ kind: "photo", src: m[2], alt: m[1] });
    at = i + m[0].length;
  }
  const rest = text.slice(at).replace(/^\n+|\n+$/g, "");
  if (rest) out.push({ kind: "text", text: rest });
  return out;
}

/** 順番待ちの一覧などで使う、写真を「[写真]」にした短い文 */
export const plainPhotos = (text: string) => text.replace(REF, "[写真]");

function Photo({ src, alt }: { src: string; alt: string }) {
  const [bad, setBad] = useState(false);
  const press = usePhotoPress(src, alt || "photo");
  if (bad) return <span className="text-[12px] opacity-70">（写真を読めません）</span>;
  return (
    <a href={src} target="_blank" rel="noopener noreferrer" className="block select-none [-webkit-touch-callout:none]" {...press}>
      <img src={src} alt={alt || "写真"} loading="lazy" draggable={false} onError={() => setBad(true)} className="max-h-64 max-w-full rounded-lg object-contain" />
    </a>
  );
}

/** 写真があれば、文字と写真を縦に並べる。無ければ文字だけ（呼び出し側の見た目のまま） */
export function WithPhotos({ text, children }: { text: string; children?: (t: string) => ReactNode }): ReactNode {
  const segs = splitPhotos(text);
  if (!segs.some((s) => s.kind === "photo")) return children ? children(text) : text;
  return (
    <div className="flex flex-col gap-1.5">
      {segs.map((s, i) => (s.kind === "photo" ? <Photo key={i} src={s.src} alt={s.alt} /> : <div key={i}>{children ? children(s.text) : s.text}</div>))}
    </div>
  );
}
