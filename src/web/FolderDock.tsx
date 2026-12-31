// 画面の下に貼り付いた、重なったカード（agent / browser / chat / meta。browser は開いている間だけ、chat は返信先があるタスクだけ）。箱に入ったファイルの束を、付箋（見出し）で開くイメージ。
// 奥から agent → browser → chat → meta の順に、少しずつ縦にずらして重なる（横は全幅）。見出しの文字は枠線の上に置いて、線を切る。見出しはタップで一番上まで伸びる（一番上にいれば一番下まで下がる）、指で上下に動かすと好きな高さまで広がる。
// 3枚は別々に動かせる。ただし手前のカードは、奥のカードより高くならない（奥は必ず見出し1枚ぶん高い）。
// 手前を高くすると奥が一緒に上がり、奥を低くすると手前が一緒に下がる（奥より高いカードができないように）。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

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

/** i 枚目が一番上まで伸びたときの高さ（奥ほど、手前の付箋ぶん低い） */
export const topHeight = (i: number, max: number) => max - i * HEAD;

/** 開いていた高さの記憶（付箋の id → px）。タスクごとに、離れても次に開いたとき同じ付箋を開き直す */
export const dockMemoryKey = (taskId: number) => `inkvault-dock:${taskId}`;

/** 見出しをタップしたときの行き先の高さ。一番上でなければ一番上まで伸ばし、すでに一番上なら一番下（畳む）まで下げる */
export const tapTarget = (h: number, i: number, n: number, max: number) => (h >= topHeight(i, max) - 1 ? closedHeight(i, n) : topHeight(i, max));

/** 自動で開くときの高さ（タップで開くときと同じ） */
export const autoOpenHeight = (rootH: number, i: number, ratio: number | undefined, min: number) => Math.max(Math.round(rootH * (ratio ?? 0.55)) - i * HEAD, min + 160);

/** 記憶した高さを、いまの付箋の並びに当てはめる（畳んでいたもの・無くなった付箋は畳んだまま。重なりの不変条件は settle が守る） */
export function restoreHeights(saved: Record<string, number> | null, ids: string[], max: number): number[] {
  const n = ids.length;
  let h = ids.map((_, i) => closedHeight(i, n));
  if (!saved) return h;
  // 手前から順に当てはめる（奥の付箋を先に当てると、手前が押し下げられる）
  for (let i = n - 1; i >= 0; i--) {
    const v = saved[ids[i]];
    if (typeof v === "number" && Number.isFinite(v) && v > closedHeight(i, n) + 1) h = settle(h, i, v, max);
  }
  return h;
}

function readSaved(key: string | undefined): Record<string, number> | null {
  if (!key) return null;
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null") as unknown;
    return v && typeof v === "object" ? (v as Record<string, number>) : null;
  } catch {
    return null;
  }
}

export function FolderDock({ tabs, onOccupy, memoryKey, autoOpen }: { tabs: DockTab[]; onOccupy?: (px: number) => void; memoryKey?: string; /** 前回開いていた付箋が無いとき、開いた時点でこの付箋（id）を開く */ autoOpen?: string }) {
  const n = tabs.length;
  const root = useRef<HTMLDivElement>(null);
  const [rootH, setRootH] = useState(700);
  const max = Math.max(n * HEAD + 120, rootH - 56);
  const mins = tabs.map((_, i) => closedHeight(i, n));
  // 開いている高さの「ほしい値」。画面が一時的に縮んでも（アプリを離れて戻る・キーボード）ここは書き換えず、
  // 見せる高さ hs だけをそのときの max に収める。画面が戻れば、元の高さに戻る（以前は縮んだ高さのまま残り、半分になっていた）
  const [want, setHs] = useState<number[]>(() => mins);
  const hs = useMemo(() => (want.length === n ? settle(want, 0, want[0], max) : mins), [want, n, max]); // eslint-disable-line react-hooks/exhaustive-deps
  const [dragging, setDragging] = useState(false);
  /** どの付箋も、タスクを開いた時点で裏で中身を読み込む（あとで引き上げたとき、描画待ちにならないように） */
  const [seen, setSeen] = useState<Set<string>>(() => new Set(tabs.map((t) => t.id)));
  /** 前回の高さを戻している間（下からにゅっと伸ばす）。戻し終えるまでは、記憶を上書きしない */
  const [entering, setEntering] = useState(false);
  const restored = useRef(false);
  const drag = useRef<{ y: number; h0: number; at: number; moved: boolean } | null>(null);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    // 裏に回っている間や、測れない（高さ 0）ときの値は取らない（戻ったときに、高さが潰れた値を引きずらない）
    const measure = () => {
      const h = el.clientHeight;
      if (h >= 120 && document.visibilityState === "visible") setRootH(h);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    document.addEventListener("visibilitychange", measure);
    return () => {
      ro.disconnect();
      document.removeEventListener("visibilitychange", measure);
    };
  }, []);

  // 前回の高さを、畳んだ状態から伸ばして戻す（2フレーム待って、高さの変化として見せる）
  useEffect(() => {
    const saved = readSaved(memoryKey);
    let target = restoreHeights(saved, tabs.map((t) => t.id), max);
    // 前回開いていたものが無ければ、指定の付箋（連絡から直接できたタスクの chat）を開く
    const auto = autoOpen ? tabs.findIndex((t) => t.id === autoOpen) : -1;
    if (auto >= 0 && !target.some((v, i) => v > mins[i] + 1)) target = settle(target, auto, autoOpenHeight(rootH, auto, tabs[auto].open, mins[auto]), max);
    const open = target.some((v, i) => v > mins[i] + 1);
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (open) {
          setEntering(true);
          setHs(target);
          setTimeout(() => setEntering(false), 520);
        }
        restored.current = true;
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
    // 開いた時（key で作り直される）に1回だけ。max は最初の測りで十分（その後の変化は下の詰めが見る）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 付箋が増減したとき（browser が開く・chat が付く・外れる）: 開いていた高さは付箋の id で引き継ぎ、新しい付箋は横から滑り込ませる
  const idsKey = tabs.map((t) => t.id).join("|");
  const prevIds = useRef(idsKey);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (prevIds.current === idsKey) return;
    const before = prevIds.current.split("|");
    prevIds.current = idsKey;
    const ids = idsKey.split("|");
    const added = ids.filter((id) => !before.includes(id));
    // 前の並びで見えていた高さ（id → px）を、新しい並びに当てはめる
    const saved: Record<string, number> = {};
    before.forEach((id, i) => {
      const v = want[i];
      if (typeof v === "number" && v > closedHeight(i, before.length) + 1) saved[id] = v;
    });
    setHs(restoreHeights(saved, ids, max));
    if (added.length) {
      setSeen((s) => new Set([...s, ...added]));
      setFresh(new Set(added));
      const t = setTimeout(() => setFresh(new Set()), 700);
      return () => clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey]);

  // いまの高さを覚える（引いている最中は覚えない）
  useEffect(() => {
    if (!memoryKey || !restored.current || dragging) return;
    try {
      const o: Record<string, number> = {};
      tabs.forEach((t, i) => {
        if (hs[i] > mins[i] + 1) o[t.id] = Math.round(hs[i]);
      });
      if (Object.keys(o).length) localStorage.setItem(memoryKey, JSON.stringify(o));
      else localStorage.removeItem(memoryKey);
    } catch {
      // 残せなくても、画面は動く
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hs, dragging]);

  // 画面が縮んだとき（キーボード）は、見せる高さを収める（上の hs。ほしい値は書き換えない）

  const isOpen = (i: number) => hs[i] > mins[i] + 1;
  const mark = (i: number) => setSeen((s) => (s.has(tabs[i].id) ? s : new Set(s).add(tabs[i].id)));
  // 動かすときは、いま見えている高さ（hs）を土台にする（見えない値を土台にすると、動かした途端にジャンプする）
  const openTo = (i: number, to: number) => {
    mark(i);
    setHs(settle(hs, i, to, max));
  };
  const close = (i: number) => setHs(settle(hs, i, mins[i], max));
  // 見出し（枠の上の線の全体）をタップ: 一番上まで、にゅっと伸びる。すでに一番上なら、一番下まで下がる（ゆっくりした動きで）
  const tap = (i: number) => {
    setEntering(true);
    setTimeout(() => setEntering(false), 520);
    const to = tapTarget(hs[i], i, n, max);
    if (to <= mins[i]) close(i);
    else openTo(i, to);
  };

  // 左の矢印: そのカードを一番上まで伸ばす。すでに一番上なら、ふだん開く高さに戻す
  const atTop = (i: number) => hs[i] >= topHeight(i, max) - 1;
  const rise = (i: number) => (atTop(i) ? openTo(i, Math.max(Math.round(rootH * (tabs[i].open ?? 0.55)) - i * HEAD, mins[i] + 160)) : openTo(i, topHeight(i, max)));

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
    setHs(settle(hs, d.at, d.h0 + dy, max));
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (!d) return;
    if (!d.moved) return tap(d.at);
    setHs(hs[d.at] - mins[d.at] < CLOSE_BELOW ? settle(hs, d.at, mins[d.at], max) : hs);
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
            className={`${fresh.has(t.id) ? "gh-dock-in " : ""}pointer-events-auto absolute inset-x-0 bottom-0 flex flex-col rounded-t-2xl border border-b-0 border-ink bg-ground shadow-[0_-3px_10px_rgb(0_0_0/0.08)] ${dragging ? "" : entering ? "transition-[height] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none" : "transition-[height] duration-200 ease-out motion-reduce:transition-none"}`}
            style={{ height: hs[i], zIndex: i + 1 }}
          >
            {/* 見出し（付箋）。ここを押すと一番上へ伸びる・一番上なら一番下へ下がる、上下に動かすと高さが変わる */}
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
            {/* 左の小さな矢印。見出しの文字と同じく、枠線の上に置いて線を切る */}
            <button
              type="button"
              onClick={() => rise(i)}
              aria-label={atTop(i) ? `${t.label}を元の高さに戻す` : `${t.label}を一番上まで広げる`}
              title={atTop(i) ? "元の高さに戻す" : "一番上まで広げる"}
              className="absolute left-3 top-0 z-10 flex h-6 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-ground text-mute transition-colors hover:text-ink active:text-ink"
            >
              <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`transition-transform duration-200 ${atTop(i) ? "rotate-180" : ""}`}>
                <path d="M6 14l6-6 6 6" />
                <path d="M6 20l6-6 6 6" opacity={0.45} />
              </svg>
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
