// 画面の下に貼り付いた、重なったカード（agent / chat / meta / log。chat は返信できるタスクだけ）。箱に入ったファイルの束を、付箋（見出し）で開くイメージ。
// 奥から agent → chat → meta → log の順に、少しずつ縦にずらして重なる（横は全幅）。見出しの文字は枠線の上に置いて、線を切る。見出しはタップで開閉、指で上下に動かすと好きな高さまで広がる。
// 3枚は別々に動かせる。ただし手前のカードは、奥のカードより高くならない（奥は必ず見出し1枚ぶん高い）。
// 手前を高くすると奥が一緒に上がり、奥を低くすると手前が一緒に下がる（奥より高いカードができないように）。
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export interface DockTab {
  id: string;
  label: string;
  node: ReactNode;
  /** 中身を、見えている高さいっぱいに置く（チャットのように、自分でスクロールするもの）。false なら、中身が長いときは中でスクロール */
  fill?: boolean;
  /** タップで開くときの高さ（画面に対する割合。既定 0.55）。やり取りを読むカードは大きめに */
  open?: number;
}

/** 見出し（付箋）の高さ。重なりのずらしも、この高さ（px） */
export const HEAD = 34;
/** 動かしたとみなす距離（px）。これより小さいものはタップ */
const MOVE = 6;
/** 畳んだ高さからこれだけ開いていなければ、離したときに畳む（px） */
const CLOSE_BELOW = 56;

/** 畳んだときの高さ（奥ほど高い。最も手前が見出し1枚ぶん） */
export const closedHeight = (i: number, n: number) => (n - i) * HEAD;

/**
 * 重なりの高さを揃える。heights[i] は i 枚目（0 が最も奥）のいまの高さ。
 * どの i も heights[i] >= heights[i+1] + HEAD になるように、動かした枚（at）の奥は上げ、手前は下げる。
 * max は最も奥（0 枚目）が取れる最大の高さ。奥から i 枚目は、そこから見出し i 枚ぶん低い。
 */
export function settle(heights: number[], at: number, to: number, max: number): number[] {
  const n = heights.length;
  const h = heights.map((v, i) => Math.max(closedHeight(i, n), v));
  h[at] = Math.min(Math.max(to, closedHeight(at, n)), max - at * HEAD);
  for (let i = at - 1; i >= 0; i--) h[i] = Math.max(h[i], h[i + 1] + HEAD);
  for (let i = at + 1; i < n; i++) h[i] = Math.max(closedHeight(i, n), Math.min(h[i], h[i - 1] - HEAD));
  return h;
}

export function FolderDock({ tabs, onOccupy }: { tabs: DockTab[]; onOccupy?: (px: number) => void }) {
  const n = tabs.length;
  const root = useRef<HTMLDivElement>(null);
  const [rootH, setRootH] = useState(700);
  const max = Math.max(n * HEAD + 120, rootH - 56);
  const mins = tabs.map((_, i) => closedHeight(i, n));
  const [hs, setHs] = useState<number[]>(() => mins);
  const [dragging, setDragging] = useState(false);
  /** 一度でも開いたものは、畳んでも中身を残す（チャットの受信を止めない） */
  const [seen, setSeen] = useState<Set<string>>(() => new Set());
  const drag = useRef<{ y: number; h0: number; at: number; moved: boolean } | null>(null);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setRootH(el.clientHeight));
    ro.observe(el);
    setRootH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  // 画面が縮んだとき（キーボード）は、はみ出さないように詰める
  useEffect(() => {
    setHs((h) => settle(h, 0, h[0], max));
  }, [max]);

  const isOpen = (i: number) => hs[i] > mins[i] + 1;
  const mark = (i: number) => setSeen((s) => (s.has(tabs[i].id) ? s : new Set(s).add(tabs[i].id)));
  const openTo = (i: number, to: number) => {
    mark(i);
    setHs((h) => settle(h, i, to, max));
  };
  const close = (i: number) => setHs((h) => settle(h, i, mins[i], max));
  const tap = (i: number) => (isOpen(i) ? close(i) : openTo(i, Math.max(Math.round(rootH * (tabs[i].open ?? 0.55)) - i * HEAD, mins[i] + 160)));

  const down = (e: React.PointerEvent, i: number) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    drag.current = { y: e.clientY, h0: hs[i], at: i, moved: false };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 取れなくても、そのまま動かせる（指が要素の外に出るまで）
    }
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dy = d.y - e.clientY;
    if (!d.moved) {
      if (Math.abs(dy) < MOVE) return;
      d.moved = true;
      setDragging(true);
      mark(d.at);
    }
    setHs((h) => settle(h, d.at, d.h0 + dy, max));
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (!d) return;
    if (!d.moved) return tap(d.at);
    setHs((h) => (h[d.at] - mins[d.at] < CLOSE_BELOW ? settle(h, d.at, mins[d.at], max) : h));
  };
  const cancel = () => {
    drag.current = null;
    setDragging(false);
  };

  // 最も奥（先頭の付箋。agent）の高さが、画面の下から占める高さ。上の本文に知らせて、隠れないように余白にする
  useEffect(() => {
    onOccupy?.(hs[0]);
  }, [hs, onOccupy]);

  // Esc で、いちばん手前の開いているカードから畳む
  useEffect(() => {
    if (!hs.some((v, i) => v > mins[i] + 1)) return;
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      for (let i = n - 1; i >= 0; i--) if (hs[i] > mins[i] + 1) return close(i);
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  });

  return (
    <div ref={root} className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      {tabs.map((t, i) => {
        const front = i + 1 < n ? hs[i + 1] : 0;
        const body = Math.max(0, hs[i] - HEAD - front);
        return (
          <section
            key={t.id}
            aria-label={t.label}
            className={`pointer-events-auto absolute inset-x-0 bottom-0 flex flex-col rounded-t-2xl border border-b-0 border-ink bg-ground shadow-[0_-3px_10px_rgb(0_0_0/0.08)] ${dragging ? "" : "transition-[height] duration-200 ease-out motion-reduce:transition-none"}`}
            style={{ height: hs[i], zIndex: i + 1 }}
          >
            {/* 見出し（付箋）。ここを押すと開閉、上下に動かすと高さが変わる */}
            <button
              type="button"
              aria-expanded={isOpen(i)}
              aria-controls={`dock-${t.id}`}
              onPointerDown={(e) => down(e, i)}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={cancel}
              onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), tap(i))}
              className="flex flex-none touch-none select-none items-start justify-center text-[13px] font-semibold text-ink"
              style={{ height: HEAD }}
            >
              {/* 文字は枠線の上に置き、線を切る（fieldset の見出しのように。背景色で線を隠す） */}
              <span className="-translate-y-1/2 bg-ground px-2.5 leading-none">{t.label}</span>
            </button>
            <div id={`dock-${t.id}`} className="min-h-0 overflow-hidden" style={{ height: body, marginBottom: i === n - 1 ? "env(safe-area-inset-bottom)" : 0 }} inert={body < 8}>
              {seen.has(t.id) && <div className={`h-full ${t.fill ? "px-3 pb-3" : "overflow-y-auto overscroll-contain px-4 pb-4"}`}>{t.node}</div>}
            </div>
          </section>
        );
      })}
    </div>
  );
}
