// 画面の下に貼り付いた「付箋」（chat / meta / log）。箱に入ったファイルの束を、付箋を引いて開くイメージ。
// 付箋をタップするとそのファイルが開き、付箋や取っ手を指で上下に動かすと、好きな高さまで広げたり畳んだりできる。
// 開いているときに別の付箋を押すと、ファイルが入れ替わる。同じ付箋を押す（または下まで引く）と畳む。
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export interface DockTab {
  id: string;
  label: string;
  node: ReactNode;
  /** 中身を、この高さいっぱいに置く（チャットのように、自分でスクロールするもの）。false なら、中身が長いときは中でスクロール */
  fill?: boolean;
}

/** 付箋の列の高さ（px） */
const TAB_H = 40;
/** 動かしたとみなす距離（px）。これより小さいものはタップ */
const MOVE = 6;
/** 離したときの高さがこれより低ければ、畳む（px） */
const CLOSE_BELOW = 96;
/** 開いたときの高さの下限（px） */
const MIN_OPEN = 160;

export function FolderDock({ tabs, onOccupy }: { tabs: DockTab[]; onOccupy?: (px: number) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<string | null>(null);
  const [h, setH] = useState(0);
  const [dragging, setDragging] = useState(false);
  /** 一度でも開いたファイルは、畳んでも中身を残す（チャットの受信を止めない） */
  const [seen, setSeen] = useState<Set<string>>(() => new Set());
  const drag = useRef<{ y: number; h0: number; tab: string | null; moved: boolean } | null>(null);
  const lastH = useRef(0);
  /** 置き場の高さ（キーボードで縮んだときも追う） */
  const [rootH, setRootH] = useState(700);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setRootH(el.clientHeight));
    ro.observe(el);
    setRootH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const maxH = () => Math.max(MIN_OPEN, rootH - TAB_H - 56);
  const openTo = (id: string, height: number) => {
    setActive(id);
    setSeen((s) => (s.has(id) ? s : new Set(s).add(id)));
    setH(height);
    lastH.current = height;
  };
  const close = () => {
    setActive(null);
    setH(0);
  };
  const tap = (id: string | null) => {
    if (!id) return;
    if (active === id) return close();
    openTo(id, active ? h : lastH.current || Math.min(maxH(), Math.round(rootH * 0.55)));
  };

  const down = (e: React.PointerEvent, tab: string | null) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    drag.current = { y: e.clientY, h0: active ? h : 0, tab, moved: false };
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
      // 畳んでいるときに上へ引いたら、触った付箋のファイルを開き始める
      if (!active) {
        const id = d.tab ?? tabs[0].id;
        setActive(id);
        setSeen((s) => (s.has(id) ? s : new Set(s).add(id)));
      }
    }
    setH(Math.max(0, Math.min(maxH(), d.h0 + dy)));
  };
  const up = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (!d) return;
    if (!d.moved) return tap(d.tab);
    const final = Math.max(0, Math.min(maxH(), d.h0 + (d.y - e.clientY)));
    if (final < CLOSE_BELOW) close();
    else {
      const v = Math.max(MIN_OPEN, final);
      setH(v);
      lastH.current = v;
    }
  };
  const cancel = () => {
    drag.current = null;
    setDragging(false);
    if (h < CLOSE_BELOW) close();
  };
  const grip = (tab: string | null) => ({
    onPointerDown: (e: React.PointerEvent) => down(e, tab),
    onPointerMove: move,
    onPointerUp: up,
    onPointerCancel: cancel,
  });

  // 付箋＋ファイルが画面の下から占める高さを、上の本文に知らせる（隠れないように余白にする）
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el || !onOccupy) return;
    const ro = new ResizeObserver(() => onOccupy(el.offsetHeight));
    ro.observe(el);
    onOccupy(el.offsetHeight);
    return () => ro.disconnect();
  }, [onOccupy]);

  // Esc で畳む
  useEffect(() => {
    if (!active) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && close();
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [active]);

  const open = active !== null;
  return (
    <div ref={root} className="pointer-events-none absolute inset-0 z-20 flex flex-col justify-end">
      <div ref={inner} className="pointer-events-auto bg-ground pb-[env(safe-area-inset-bottom)]">
        {/* 付箋の列。ここを上に引いても開く */}
        <div role="tablist" aria-label="chat・meta・log" {...grip(null)} className="relative flex touch-none select-none items-end gap-1.5 border-b border-ink px-4" style={{ height: TAB_H }}>
          {tabs.map((t, i) => {
            const on = t.id === active;
            return (
              <button
                key={t.id}
                role="tab"
                aria-selected={on}
                aria-controls={`dock-${t.id}`}
                onPointerDown={(e) => {
                  // 付箋を押したら、どの付箋かを覚えて列の処理に渡す
                  e.stopPropagation();
                  down(e, t.id);
                }}
                onClick={(e) => e.detail === 0 && tap(t.id)}
                className={`relative -mb-px flex h-[34px] min-w-[72px] items-center justify-center rounded-t-xl border border-ink px-4 text-[13px] font-semibold ${on ? "z-10 h-[38px] border-b-ground bg-ground text-ink" : "bg-chip/60 text-ink-2"}`}
                style={{ marginLeft: i === 0 ? 0 : -2 }}
              >
                {t.label}
              </button>
            );
          })}
          <span className="ml-auto self-center text-mute" aria-hidden="true">
            <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={`transition-transform duration-200 ${open ? "rotate-180" : ""}`}>
              <path d="M6 15l6-6 6 6" />
            </svg>
          </span>
        </div>
        {/* 開いたファイル。高さは指で自由に変えられる */}
        <div
          className={`relative flex flex-col overflow-hidden ${dragging ? "" : "transition-[height] duration-200 ease-out motion-reduce:transition-none"}`}
          style={{ height: open ? Math.min(h, maxH()) : 0 }}
          inert={!open}
        >
          <div {...grip(active)} className="flex h-5 flex-none touch-none items-center justify-center" aria-hidden="true">
            <span className="h-1 w-9 rounded-full bg-line-2" />
          </div>
          <div className="min-h-0 flex-1">
            {tabs.map((t) =>
              seen.has(t.id) ? (
                <div key={t.id} id={`dock-${t.id}`} role="tabpanel" hidden={t.id !== active} className={`h-full ${t.fill ? "px-3 pb-3" : "overflow-y-auto overscroll-contain px-4 pb-6"}`}>
                  {t.node}
                </div>
              ) : null,
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
