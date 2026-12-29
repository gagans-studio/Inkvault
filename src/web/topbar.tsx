// アプリの上のバー。左に今いる場所、右に検索・接続の状態。メニューのボタンは画面の右端・縦の中央に浮かせる（扇の中心と同じ位置）。
// メニューのボタン: 押す → タスク / 長押し（スマホ）・右クリック（PC）→ 扇形のメニュー。
// タスクは扇に入れない（ボタンを押す）。画面の右端・縦の中央を中心に、左向きの半円（180°）で、内側の輪（よく使う2つ: Vault・Memos）と外側の輪（残りすべて）が、すき間なく並ぶ。
// スマホは指を離した項目へ移る（指をそのまま半円までずらして離す）。どこも選ばず離したら、そのまま残して押して選ぶ。PC は項目を押す。
import { useEffect, useRef, useState } from "react";
import { Badge, Icon, MENU, useBadges } from "./ui";
import { haptic } from "./touch";
import { isTasksScreen, SettingsGear } from "./pagehead";
import { useLinkDown } from "./link-state";

const LONG_MS = 220; // 長押しの長さ。普通の押し（〜150ms）とは分け、OS の長押し（約500ms）より先に出す
const R0 = 36; // 内側の輪の内側（中心のボタンの外）
const R1 = 126; // 内側の輪と外側の輪の境目
const R2 = 232; // 外側の輪の外側（画面が低い・狭いときは縮める。radii）
const SPAN = 180; // 扇が開く角度（半円）
const EDGE = 30; // 中心を画面の右端から離す距離＝ボタン（right-2.5 の size-10）の中心
const GAP = 3; // 扇どうしのすき間（px）

type Item = (typeof MENU)[number];

/** 扇に並べる項目。タスクは右端のボタンを押せば開くので、扇には入れない（その分、1つあたりの角度が広がって文字が収まる） */
const FAN = MENU.filter((m) => m.href !== "#/");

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

/** 輪の半径。画面が低い・狭いときは外縁を縮めて、半円が画面の外にはみ出さないようにする */
function radii(cx: number, cy: number) {
  const right = cx > innerWidth / 2;
  const room = Math.min(right ? cx : innerWidth - cx, cy, innerHeight - cy) - 6;
  const r2 = Math.max(R0 + 60, Math.min(R2, room));
  return { r1: R0 + (r2 - R0) * ((R1 - R0) / (R2 - R0)), r2 };
}

/** 扇を開く中心。画面の右端・縦の中央（昔の三点メニューの位置）。指を置いたボタンの位置とは別 */
export const fanCenter = () => ({ x: innerWidth - EDGE, y: innerHeight / 2 });

/** 扇形メニューの並び。内側の輪＝FAN の main（よく使う）、外側の輪＝そのほか。
 * 中心が右寄りなら左向き、左寄りなら右向きに、半円（SPAN）を開く。
 * 角度は 90°＝真下、180°＝真横（中心から画面の内側へ）、270°＝真上。各項目は同じ角度ずつ分け合い、輪のすき間は GAP だけ */
export function layout(cx: number, cy: number) {
  const right = cx > innerWidth / 2;
  const { r1: R1x, r2: R2x } = radii(cx, cy);
  const at = (r: number, deg: number) => {
    const a = (Math.PI / 180) * deg;
    const dx = Math.cos(a) * r;
    return { x: right ? cx + dx : cx - dx, y: cy + Math.sin(a) * r };
  };
  const f = (n: number) => n.toFixed(1);
  const ring = (items: Item[], r0: number, r1: number, outer: boolean) =>
    items.map((m, i) => {
      const a0 = 90 + (SPAN * i) / items.length;
      const a1 = 90 + (SPAN * (i + 1)) / items.length;
      // すき間: 角度は半径に合わせて、半径は両側から GAP/2 ずつ縮める
      const ri0 = r0 + GAP / 2;
      const ri1 = r1 - GAP / 2;
      const pa = (r: number) => ((GAP / 2 / r) * 180) / Math.PI;
      const sweep = right ? 1 : 0;
      const p1 = at(ri1, a0 + pa(ri1));
      const p2 = at(ri1, a1 - pa(ri1));
      const p3 = at(ri0, a1 - pa(ri0));
      const p4 = at(ri0, a0 + pa(ri0));
      const path = `M${f(p1.x)} ${f(p1.y)}A${f(ri1)} ${f(ri1)} 0 0 ${sweep} ${f(p2.x)} ${f(p2.y)}L${f(p3.x)} ${f(p3.y)}A${f(ri0)} ${f(ri0)} 0 0 ${1 - sweep} ${f(p4.x)} ${f(p4.y)}Z`;
      const mid = at((r0 + r1) / 2, (a0 + a1) / 2);
      return { m, outer, a0, a1, r0, r1, path, x: mid.x, y: mid.y };
    });
  return [...ring(FAN.filter((m) => m.main), R0, R1x, false), ...ring(FAN.filter((m) => !m.main), R1x, R2x, true)];
}
type Placed = ReturnType<typeof layout>[number];

/** 画面の点 (px, py) が、どの扇の上か（無ければ null）。すき間も含めて、隣どうしに穴を作らない */
export function hit(cx: number, cy: number, px: number, py: number): number | null {
  const right = cx > innerWidth / 2;
  const dx = px - cx;
  const dy = py - cy;
  const r = Math.hypot(dx, dy);
  let deg = (Math.atan2(dy, right ? dx : -dx) * 180) / Math.PI;
  if (deg < 0) deg += 360; // 中心より上（270° 側）も同じ向きで数える
  const i = layout(cx, cy).findIndex((p) => r >= p.r0 && r < p.r1 && deg >= p.a0 && deg < p.a1);
  return i < 0 ? null : i;
}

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
        <svg className="absolute left-0 top-0" width={innerWidth} height={innerHeight} aria-hidden="false">
          {placed.map((p, i) => {
            const m = p.m;
            const on = hot === i;
            const cur = inSection(hash, m);
            return (
              <a
                key={m.href}
                role="menuitem"
                aria-label={m.label}
                href={m.to ?? m.href}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!sticky) e.preventDefault();
                  onPick(m);
                }}
                draggable={false}
              >
                <path
                  d={p.path}
                  // 出るときは、ボタンの位置から ふわっと広がる。内側の輪から順に
                  className={`gh-fan-in cursor-pointer stroke-line/60 transition-[fill] ${on ? "fill-approve" : cur ? "fill-chip" : "fill-panel"}`}
                  style={{ transformOrigin: `${center.x}px ${center.y}px`, animationDelay: `${i * 26}ms` }}
                />
              </a>
            );
          })}
        </svg>
        {placed.map((p, i) => {
          const m = p.m;
          const on = hot === i;
          return (
            <div
              key={m.href}
              aria-hidden="true"
              style={{ left: p.x, top: p.y, ["--dx" as string]: `${center.x - p.x}px`, ["--dy" as string]: `${center.y - p.y}px`, animationDelay: `${i * 26}ms` }}
              className={`gh-radial-item pointer-events-none absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center gap-0.5 text-[10px] font-semibold ${on ? "text-ink" : inSection(hash, m) ? "text-ink" : "text-ink-2"}`}
            >
              <span className="relative flex">
                <Icon name={m.icon} size={p.outer ? 18 : 20} />
                <Badge n={m.badge ? b[m.badge] : 0} />
              </span>
              {m.label}
            </div>
          );
        })}
      </nav>
    </div>
  );
}

export function TopBar({ online }: { online: boolean }) {
  const hash = useHash();
  const linkDown = useLinkDown();
  const b = useBadges();
  const here = MENU.find((m) => inSection(hash, m));
  const [radial, setRadial] = useState<{ x: number; y: number; sticky: boolean } | null>(null);
  const [hot, setHot] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longed = useRef(false);

  useEffect(() => {
    const close = () => (setRadial(null), noSelect(false));
    addEventListener("hashchange", close);
    return () => removeEventListener("hashchange", close);
  }, []);

  const center = fanCenter;
  const nearest = (px: number, py: number, c: { x: number; y: number }) => hit(c.x, c.y, px, py);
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
        <span className="truncate">{here?.label ?? "Tasks"}</span>
      </a>
      <div className="ml-auto flex items-center gap-0.5">
        {linkDown && (
          <a href="#/settings" title="通知のつなぎが切れています。Tailscale を確かめてください" aria-label="通知: 切断中" className="mr-1 flex h-6 items-center rounded-full bg-orange px-2 text-[11px] font-bold text-white no-underline">
            通知: 切断中
          </a>
        )}
        {!online && <span title="接続を待っています" aria-label="接続を待っています" className="mr-1 flex size-6 items-center justify-center rounded-full bg-orange text-[12px] font-bold text-white">!</span>}
        <a href="#/search" aria-label="Search" title="Search" className="flex size-10 items-center justify-center rounded-full text-ink-2 hover:bg-chip">
          <Icon name="search" size={19} />
        </a>
        {isTasksScreen(hash) && <SettingsGear size={40} />}
        <button
          type="button"
          aria-label="Menu"
          aria-haspopup="menu"
          aria-expanded={!!radial}
          title="タスク（長押し・右クリックでメニュー）"
          className="fixed right-2.5 top-1/2 z-30 flex size-10 -translate-y-1/2 select-none items-center justify-center rounded-full border border-line bg-panel/90 text-ink shadow-md hover:bg-chip [-webkit-touch-callout:none] [touch-action:none] [-webkit-user-select:none]"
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
              noSelect(true); // 長押しが成立したら、ページの文字を選択させない（普通の押しでは全要素のスタイルを引き直さない）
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
            if (!longed.current) return void (location.hash = "#/"); // 普通に押したらタスク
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
          }}
          onContextMenu={(e) => {
            e.preventDefault(); // 長押しの OS メニューは出さない
            if (timer.current) clearTimeout(timer.current);
            if (!longed.current && !radial) {
              noSelect(true);
              setRadial({ ...center(), sticky: true });
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              location.hash = "#/";
            }
          }}
        >
          <Icon name="menu" size={21} />
          {b.home > 0 && <span className="absolute right-1 top-1 size-2 rounded-full bg-orange" aria-hidden="true" />}
        </button>
      </div>
      {radial && <Radial center={radial} hot={hot} sticky={radial.sticky} onPick={go} onClose={() => (setRadial(null), noSelect(false))} />}
    </header>
  );
}
