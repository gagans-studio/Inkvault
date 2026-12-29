// 待っている言葉の「…」を、一点ずつ現れる3つの点にする。動きを減らす設定では止まった「…」
import type { ReactNode } from "react";
import { RingMark } from "./loading";

export function Dots() {
  return (
    <span className="pl-dots" aria-hidden="true">
      <i>.</i>
      <i>.</i>
      <i>.</i>
    </span>
  );
}

/** 「保存しています…」のような言葉なら、最後の「…」（か ...）を動く点にする。ほかはそのまま */
export function ing(text: string): ReactNode {
  const m = text.match(/^(.*?)(…|\.\.\.)$/s);
  if (!m) return text;
  return (
    <>
      {m[1]}
      <Dots />
      <span className="sr-only">…</span>
    </>
  );
}

/**
 * 押してから結果が出るまで数秒かかる操作（暗号化など）の間、画面を薄く覆って「動いている」ことを見せる。
 * 下の画面は押せなくする（二度押し・途中の編集を防ぐ）。動くのはリングだけ（動きを減らす設定では止まる）
 */
export function BusyVeil({ label }: { label: string }) {
  return (
    <div className="pl-busy-veil fixed inset-0 z-[70] flex items-center justify-center bg-black/45 px-6" role="status" aria-live="polite">
      <div className="pl-busy-card flex min-w-[220px] max-w-[320px] flex-col items-center gap-3 rounded-2xl border border-line bg-panel px-6 py-5 text-center shadow-xl">
        <RingMark size={44} />
        <span className="text-[13.5px] font-semibold text-ink">{ing(label)}</span>
      </div>
    </div>
  );
}

/** 考え中・作業中の小さな回るリング（行やボタンの頭に置く。文字と同じ高さ。色は文字の色） */
export function MiniSpinner({ className = "" }: { className?: string }) {
  return <span className={`pl-spin ${className}`} aria-hidden="true" />;
}
