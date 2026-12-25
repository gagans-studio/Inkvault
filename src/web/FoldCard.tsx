// 黒い枠のカード。枠の上辺を切って名前（chat / meta / log）を書く。
// 畳んでいるときは1行だけ。上にスワイプ（またはタップ）で広がり、下にスワイプで畳む。
import { useEffect, useRef, useState, type ReactNode } from "react";

/** 指の動きが縦で、これ以上動いたらスワイプとみなす（px） */
const SWIPE = 36;

export function FoldCard({ label, summary, open, onOpenChange, children }: { label: string; summary?: ReactNode; open: boolean; onOpenChange: (open: boolean) => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const first = useRef(true);
  // 一度でも開いたら中身を残す（閉じても、チャットの受信などを止めない）
  const [seen, setSeen] = useState(open);
  useEffect(() => {
    if (!open) return;
    setSeen(true);
    // 開く動きが終わるころ、カードの頭が見える位置まで画面を送る（最初の描画では動かさない）
    if (first.current) return;
    const t = setTimeout(() => box.current?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }), 320);
    return () => clearTimeout(t);
  }, [open]);
  useEffect(() => {
    first.current = false;
  }, []);

  const id = `fold-${label}`;
  return (
    <div ref={box} className="relative mt-6 scroll-mt-3 rounded-xl border border-ink">
      <span className="pointer-events-none absolute -top-[11px] left-3 bg-ground px-2 text-[12.5px] font-semibold leading-[22px] text-ink">{label}</span>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => onOpenChange(!open)}
        onTouchStart={(e) => {
          const t = e.touches[0];
          start.current = { x: t.clientX, y: t.clientY };
        }}
        onTouchEnd={(e) => {
          const s = start.current;
          start.current = null;
          if (!s) return;
          const t = e.changedTouches[0];
          const dy = t.clientY - s.y;
          const dx = t.clientX - s.x;
          if (Math.abs(dy) < SWIPE || Math.abs(dy) < Math.abs(dx) * 1.2) return;
          // スワイプのあとに click が来ても、もう一度切り替えない
          e.preventDefault();
          onOpenChange(dy < 0);
        }}
        className="flex min-h-12 w-full items-center gap-2 rounded-xl px-4 pb-1 pt-2 text-left"
      >
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-mute">{summary}</span>
        <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`flex-none text-mute transition-transform duration-300 ${open ? "rotate-180" : ""}`}>
          <path d="M6 15l6-6 6 6" />
        </svg>
      </button>
      <div id={id} className={`grid transition-[grid-template-rows,visibility] duration-300 ease-out motion-reduce:transition-none ${open ? "visible" : "invisible"}`} style={{ gridTemplateRows: open ? "1fr" : "0fr" }} inert={!open}>
        <div className="min-h-0 overflow-hidden">
          <div className="px-4 pb-4 pt-1">{seen && children}</div>
        </div>
      </div>
    </div>
  );
}
