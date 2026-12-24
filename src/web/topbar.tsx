// アプリの上のバー。左に今いる場所、右に検索・接続の状態・メニュー。
// メニューのボタン: 押す → 全項目の一覧 / 長押し（スマホ）・右クリック（PC）→ 半円のメニュー。
// 半円は、指を離したところの項目へ移る（スマホ）。PC は項目を押す。出すのは主要な項目（MENU の main）だけ。
import { useEffect, useRef, useState } from "react";
import { Badge, Icon, MENU, useBadges } from "./ui";
import { haptic } from "./touch";

const LONG_MS = 380;
const RADIUS = 150;
const HIT = 34;
const SIZE = 54;

type Item = (typeof MENU)[number];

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

/** 半円の項目の位置。中心はボタンそのもの。ボタンが右寄りなら左下へ、左寄りなら右下へ、下向きの扇を開く（画面の外にはみ出さない） */
function placeItems(cx: number, cy: number, n: number) {
  const right = cx > innerWidth / 2;
  return Array.from({ length: n }, (_, i) => {
    const t = n === 1 ? 0.5 : i / (n - 1);
    const a = (Math.PI / 180) * (90 + 90 * t); // 真下 → 真横
    const dx = Math.cos(a) * RADIUS; // 0 → -R（右寄りなら、そのまま左へ）
    return { x: right ? cx + dx : cx - dx, y: cy + Math.sin(a) * RADIUS };
  });
}

function Radial({ center, hot, items, sticky, onPick, onClose }: { center: { x: number; y: number }; hot: number | null; items: Item[]; sticky: boolean; onPick: (m: Item) => void; onClose: () => void }) {
  const pos = placeItems(center.x, center.y, items.length);
  const opened = useRef(performance.now()); // 出した直後の指の離し・長押しの contextmenu で閉じないように
  const b = useBadges();
  const hash = useHash();
  return (
    <div className="fixed inset-0 z-[60]" onClick={() => performance.now() - opened.current > 450 && onClose()} onContextMenu={(e) => e.preventDefault()} role="presentation">
      <div className="absolute inset-0 bg-black/40" />
      <div className="absolute flex size-11 items-center justify-center rounded-full bg-ink text-paper" style={{ left: center.x - 22, top: center.y - 22 }} aria-hidden="true">
        <Icon name="close" size={20} />
      </div>
      <nav role="menu" aria-label="Menu">
        {items.map((m, i) => {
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
              style={{ left: pos[i].x - SIZE / 2, top: pos[i].y - SIZE / 2, width: SIZE, height: SIZE }}
              className={`absolute flex flex-col items-center justify-center gap-0.5 rounded-full text-[10.5px] font-semibold no-underline transition-transform ${on ? "scale-110 bg-approve text-ink" : cur ? "bg-chip text-ink" : "bg-panel text-ink-2"}`}
            >
              <span className="relative flex">
                <Icon name={m.icon} size={20} />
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

/** 全項目の一覧（メニューを押したとき）。小項目も並べる */
function MenuSheet({ onClose }: { onClose: () => void }) {
  const b = useBadges();
  const hash = useHash();
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50" role="presentation">
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-label="Menu" className="absolute inset-x-0 top-[var(--topbar-h)] mx-auto flex max-h-[calc(100dvh-var(--topbar-h)-12px)] w-full max-w-[520px] flex-col overflow-y-auto rounded-b-2xl bg-ground px-2 pb-3 shadow-lg md:right-3 md:left-auto md:mr-0 md:w-[360px]">
        {MENU.map((m) => {
          const on = inSection(hash, m);
          const n = m.badge ? b[m.badge] : 0;
          return (
            <div key={m.href} className="flex flex-col">
              <a href={m.to ?? m.href} onClick={onClose} aria-current={on ? "page" : undefined} className={`flex min-h-11 items-center gap-3 rounded-xl px-3 text-[14.5px] no-underline ${on ? "bg-chip font-semibold text-ink" : "text-ink-2 hover:bg-chip/60"}`}>
                <span className="relative flex">
                  <Icon name={m.icon} size={20} />
                  <Badge n={n} />
                </span>
                {m.label}
              </a>
              {m.sub && (
                <div className="flex flex-wrap gap-1.5 pb-1.5 pl-11 pr-2 pt-0.5">
                  {m.sub.map((x) => (
                    <a key={x.href} href={x.href} onClick={onClose} className={`rounded-pill border px-2.5 py-1 text-[12px] no-underline ${hash === x.href ? "border-ink text-ink" : "border-line-2 text-ink-2"}`}>
                      {x.label}
                    </a>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function TopBar({ online }: { online: boolean }) {
  const hash = useHash();
  const b = useBadges();
  const here = MENU.find((m) => inSection(hash, m));
  const [sheet, setSheet] = useState(false);
  const [radial, setRadial] = useState<{ x: number; y: number; sticky: boolean } | null>(null);
  const [hot, setHot] = useState<number | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longed = useRef(false);
  const main = MENU.filter((m) => m.main);

  useEffect(() => {
    const close = () => (setSheet(false), setRadial(null));
    addEventListener("hashchange", close);
    return () => removeEventListener("hashchange", close);
  }, []);

  const center = () => {
    const r = btn.current!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  const nearest = (px: number, py: number, c: { x: number; y: number }) => {
    const pos = placeItems(c.x, c.y, main.length);
    let best: number | null = null;
    let d = HIT + 8;
    pos.forEach((p, i) => {
      const dd = Math.hypot(p.x - px, p.y - py);
      if (dd < d) (d = dd), (best = i);
    });
    return best;
  };
  const go = (m: Item) => {
    setRadial(null);
    setHot(null);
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
          aria-expanded={sheet || !!radial}
          title="Menu（長押し・右クリックで半円）"
          className="relative flex size-10 select-none items-center justify-center rounded-full text-ink hover:bg-chip [-webkit-touch-callout:none] [touch-action:none]"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            longed.current = false;
            try {
              e.currentTarget.setPointerCapture(e.pointerId); // 指が動いても、離すところまでこのボタンが受ける
            } catch {
              /* 取れなくても動く */
            }
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => {
              longed.current = true;
              haptic("tap");
              setRadial({ ...center(), sticky: false });
            }, LONG_MS);
          }}
          onPointerMove={(e) => {
            if (radial && !radial.sticky) setHot(nearest(e.clientX, e.clientY, radial));
          }}
          onPointerUp={(e) => {
            if (timer.current) clearTimeout(timer.current);
            timer.current = null;
            if (!longed.current) return setSheet((v) => !v);
            const pick = radial && !radial.sticky ? nearest(e.clientX, e.clientY, radial) : null;
            if (pick !== null) go(main[pick]);
            else if (radial) setRadial({ ...radial, sticky: true }); // どこも選ばず離したら、押して選べる形で残す
            setHot(null);
          }}
          onPointerCancel={() => {
            // 長押しの途中で OS が指を取り上げても（contextmenu など）、出した半円は消さない
            if (timer.current) clearTimeout(timer.current);
            timer.current = null;
            if (longed.current) setRadial((r) => (r ? { ...r, sticky: true } : r));
          }}
          onContextMenu={(e) => {
            e.preventDefault(); // 長押しの OS メニューは出さない
            if (timer.current) clearTimeout(timer.current);
            if (!longed.current && !radial) setRadial({ ...center(), sticky: true });
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setSheet((v) => !v);
            }
          }}
        >
          <Icon name="menu" size={21} />
          {b.home > 0 && <span className="absolute right-1.5 top-1.5 size-2 rounded-full bg-orange" aria-hidden="true" />}
        </button>
      </div>
      {sheet && <MenuSheet onClose={() => setSheet(false)} />}
      {radial && <Radial center={radial} hot={hot} items={main} sticky={radial.sticky} onPick={go} onClose={() => setRadial(null)} />}
    </header>
  );
}
