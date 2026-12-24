// アプリの上のバー。左に今いる場所、右に検索・接続の状態・メニュー。
// メニューのボタン: 押す → Inbox / 長押し（スマホ）・右クリック（PC）→ 二重の円のメニュー。
// 内側の円はよく使う3つ（Tasks・Memos・Vault）、外側の円は残りすべて。スマホは指を離した項目へ移る、PC は項目を押す。
import { useEffect, useRef, useState } from "react";
import { Badge, Icon, MENU, useBadges } from "./ui";
import { haptic } from "./touch";

const LONG_MS = 380;
const R_IN = 98; // 内側の円（よく使う項目）
const R_OUT = 178; // 外側の円（そのほか）
const SIZE_IN = 52;
const SIZE_OUT = 46;
const HIT = 30;

type Item = (typeof MENU)[number];

/** 押している間・メニューを出している間は、ページ全体で文字の選択をさせない（スマホの長押しで文字が選ばれる対策） */
const noSelect = (on: boolean) => document.documentElement.classList.toggle("gh-noselect", on);

const inSection = (hash: string, m: Item) =>
  (m.href === "#/" ? hash === "#/" || hash === "" : hash === m.href || hash.startsWith(`${m.href}?`) || hash.startsWith(`${m.href}/`)) || (m.match ?? []).some((x) => hash.startsWith(x));

function useHash() {
  const [h, setH] = useState(location.hash || "#/");
  useEffect(() => {
    const fn = () => setH(location.hash || "#/");
    addEventListener("hashchange", fn);
    return () => removeEventListener("hashchange", fn);
  }, []);
  return h;
}

/** 円メニューに並べる項目と、その位置。内側＝MENU の main（よく使う）、外側＝そのほか。
 * 中心はボタンそのもの。ボタンが右寄りなら左下へ、左寄りなら右下へ、下向きの扇を開く（画面の外にはみ出さない） */
export function layout(cx: number, cy: number) {
  const right = cx > innerWidth / 2;
  const at = (r: number, deg: number) => {
    const a = (Math.PI / 180) * deg; // 90°＝真下、180°＝真横
    const dx = Math.cos(a) * r;
    return { x: right ? cx + dx : cx - dx, y: cy + Math.sin(a) * r };
  };
  const inner = MENU.filter((m) => m.main);
  const outer = MENU.filter((m) => !m.main);
  const spread = (n: number, from: number, to: number) => (i: number) => (n === 1 ? (from + to) / 2 : from + ((to - from) * i) / (n - 1));
  const di = spread(inner.length, 98, 164);
  const dou = spread(outer.length, 88, 168);
  return [
    ...inner.map((m, i) => ({ m, size: SIZE_IN, ...at(R_IN, di(i)) })),
    ...outer.map((m, i) => ({ m, size: SIZE_OUT, ...at(R_OUT, dou(i)) })),
  ];
}
type Placed = ReturnType<typeof layout>[number];

function Radial({ center, hot, sticky, onPick, onClose }: { center: { x: number; y: number }; hot: number | null; sticky: boolean; onPick: (m: Item) => void; onClose: () => void }) {
  const placed = layout(center.x, center.y);
  const opened = useRef(performance.now()); // 出した直後の指の離し・長押しの contextmenu で閉じないように
  const b = useBadges();
  const hash = useHash();
  return (
    <div className="gh-radial fixed inset-0 z-[60] select-none [-webkit-touch-callout:none]" onClick={() => performance.now() - opened.current > 450 && onClose()} onContextMenu={(e) => e.preventDefault()} role="presentation">
      <div className="gh-radial-back absolute inset-0 bg-black/40" />
      <div className="absolute flex size-11 items-center justify-center rounded-full bg-ink text-paper" style={{ left: center.x - 22, top: center.y - 22 }} aria-hidden="true">
        <Icon name="close" size={20} />
      </div>
      <nav role="menu" aria-label="Menu">
        {placed.map((p, i) => {
          const m = p.m;
          const on = hot === i;
          const cur = inSection(hash, m);
          return (
            <a
              key={m.href}
              role="menuitem"
              href={m.to ?? m.href}
              onClick={(e) => {
                e.stopPropagation();
                if (!sticky) e.preventDefault();
                onPick(m);
              }}
              // 出るときは、ボタンの位置から ふわっと広がる（--dx/--dy＝ボタンまでの差）。内側の円から順に
              style={{ left: p.x - p.size / 2, top: p.y - p.size / 2, width: p.size, height: p.size, ["--dx" as string]: `${center.x - p.x}px`, ["--dy" as string]: `${center.y - p.y}px`, animationDelay: `${i * 26}ms` }}
              className={`gh-radial-item absolute flex select-none flex-col items-center justify-center gap-0.5 rounded-full text-[10px] font-semibold no-underline transition-transform [-webkit-touch-callout:none] ${on ? "scale-110 bg-approve text-ink" : cur ? "bg-chip text-ink" : "bg-panel text-ink-2"}`}
              draggable={false}
            >
              <span className="relative flex">
                <Icon name={m.icon} size={p.size > 48 ? 20 : 18} />
                <Badge n={m.badge ? b[m.badge] : 0} />
              </span>
              {m.label}
            </a>
          );
        })}
      </nav>
    </div>
  );
}

export function TopBar({ online }: { online: boolean }) {
  const hash = useHash();
  const b = useBadges();
  const here = MENU.find((m) => inSection(hash, m));
  const [radial, setRadial] = useState<{ x: number; y: number; sticky: boolean } | null>(null);
  const [hot, setHot] = useState<number | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longed = useRef(false);

  useEffect(() => {
    const close = () => (setRadial(null), noSelect(false));
    addEventListener("hashchange", close);
    return () => removeEventListener("hashchange", close);
  }, []);

  const center = () => {
    const r = btn.current!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  const nearest = (px: number, py: number, c: { x: number; y: number }) => {
    let best: number | null = null;
    let d = Infinity;
    layout(c.x, c.y).forEach((p, i) => {
      const dd = Math.hypot(p.x - px, p.y - py);
      if (dd < Math.max(HIT, p.size / 2 + 6) && dd < d) (d = dd), (best = i);
    });
    return best;
  };
  const go = (m: Item) => {
    setRadial(null);
    setHot(null);
    noSelect(false);
    location.hash = (m.to ?? m.href).replace(/^#/, "");
  };

  return (
    <header className="flex flex-none items-center gap-1 border-b border-line/60 bg-ground px-3 pb-1.5 pt-[max(env(safe-area-inset-top),6px)]" style={{ minHeight: "var(--topbar-h)" }}>
      <a href={here?.href ?? "#/"} className="flex min-w-0 items-center gap-2 px-1 text-[15px] font-bold text-ink no-underline">
        <Icon name={here?.icon ?? "chat"} size={18} />
        <span className="truncate">{here?.label ?? "Inbox"}</span>
      </a>
      <div className="ml-auto flex items-center gap-0.5">
        {!online && <span title="接続を待っています" aria-label="接続を待っています" className="mr-1 flex size-6 items-center justify-center rounded-full bg-orange text-[12px] font-bold text-white">!</span>}
        <a href="#/search" aria-label="Search" title="Search" className="flex size-10 items-center justify-center rounded-full text-ink-2 hover:bg-chip">
          <Icon name="search" size={19} />
        </a>
        <button
          ref={btn}
          type="button"
          aria-label="Menu"
          aria-haspopup="menu"
          aria-expanded={!!radial}
          title="Inbox（長押し・右クリックでメニュー）"
          className="relative flex size-10 select-none items-center justify-center rounded-full text-ink hover:bg-chip [-webkit-touch-callout:none] [touch-action:none] [-webkit-user-select:none]"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            longed.current = false;
            noSelect(true); // 押している間は、ページの文字を選択させない（長押しで選択されるのを防ぐ）
            try {
              e.currentTarget.setPointerCapture(e.pointerId); // 指が動いても、離すところまでこのボタンが受ける
            } catch {
              /* 取れなくても動く */
            }
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => {
              longed.current = true;
              haptic("tap");
              getSelection()?.removeAllRanges();
              setRadial({ ...center(), sticky: false });
            }, LONG_MS);
          }}
          onPointerMove={(e) => {
            if (radial && !radial.sticky) setHot(nearest(e.clientX, e.clientY, radial));
          }}
          onPointerUp={(e) => {
            if (timer.current) clearTimeout(timer.current);
            timer.current = null;
            if (!longed.current) {
              noSelect(false);
              return void (location.hash = "#/"); // 普通に押したら Inbox
            }
            const pick = radial && !radial.sticky ? nearest(e.clientX, e.clientY, radial) : null;
            if (pick !== null) go(layout(radial!.x, radial!.y)[pick].m);
            else if (radial) setRadial({ ...radial, sticky: true }); // どこも選ばず離したら、押して選べる形で残す
            setHot(null);
          }}
          onPointerCancel={() => {
            // 長押しの途中で OS が指を取り上げても（contextmenu など）、出した半円は消さない
            if (timer.current) clearTimeout(timer.current);
            timer.current = null;
            if (longed.current) setRadial((r) => (r ? { ...r, sticky: true } : r));
            else noSelect(false);
          }}
          onContextMenu={(e) => {
            e.preventDefault(); // 長押しの OS メニューは出さない
            if (timer.current) clearTimeout(timer.current);
            if (!longed.current && !radial) setRadial({ ...center(), sticky: true });
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              location.hash = "#/";
            }
          }}
        >
          <Icon name="menu" size={21} />
          {b.home > 0 && <span className="absolute right-1.5 top-1.5 size-2 rounded-full bg-orange" aria-hidden="true" />}
        </button>
      </div>
      {radial && <Radial center={radial} hot={hot} sticky={radial.sticky} onPick={go} onClose={() => (setRadial(null), noSelect(false))} />}
    </header>
  );
}
