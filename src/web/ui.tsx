import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type AgentProfile, findProfile, type NavBadges } from "../shared/types";
import { getAbout, ownerName } from "./identity";

export const ME: AgentProfile = {
  id: "me",
  get name() {
    return ownerName();
  },
  get initial() {
    return [...ownerName()][0] ?? "?";
  },
  color: "var(--color-me)",
  get avatar() {
    return getAbout().ownerAvatar;
  },
};

export function profileOf(agents: AgentProfile[], id: string): AgentProfile {
  if (id === "me") return ME;
  const hit = findProfile(agents, id);
  if (hit) return { ...hit, id };
  return agents.find((a) => a.id === id) ?? { id, name: id, initial: id.slice(0, 1).toUpperCase(), color: "var(--color-unknown)" };
}

/** 息づかいの周期と開始のずれ（id から決める。人ごとにテンポが違い、並べても揃わない） */
export function aliveTiming(id: string): { duration: number; delay: number } {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { duration: 4200 + (h % 2400), delay: -((h >>> 8) % 4000) };
}

/**
 * プロファイルのアイコン。大きめ（40px〜）で自分以外なら、待っている間ゆっくり息をする。
 * nod が変わるたびに、うなずく（メッセージを受け取ったとき）。動きを減らす設定では止まる
 */
export function Avatar({ p, size = 34, ring, alive, nod }: { p: AgentProfile; size?: number; ring?: string; alive?: boolean; nod?: number }) {
  const inner = p.avatar ? (
    <img src={p.avatar} alt={p.name} className="block size-full rounded-full object-cover" draggable={false} />
  ) : (
    <span
      className={`flex items-center justify-center rounded-full font-bold ${p.id === "me" ? "text-ink" : "text-on"}`}
      style={{ width: "100%", height: "100%", background: p.color, fontSize: size * 0.4 }}
    >
      {p.initial}
    </span>
  );
  const breathing = alive ?? (size >= 40 && p.id !== "me");
  const t = aliveTiming(p.id);
  const body = (
    <span
      className={`block size-full ${breathing ? "gh-breathe-av" : ""}`}
      style={breathing ? { animationDuration: `${t.duration}ms`, animationDelay: `${t.delay}ms` } : undefined}
    >
      {nod ? <span key={nod} className="gh-nod block size-full">{inner}</span> : inner}
    </span>
  );
  if (!ring) return <span className="block flex-none" style={{ width: size, height: size }}>{body}</span>;
  return (
    <span className="block flex-none rounded-full p-[3px]" style={{ width: size, height: size, border: `3px solid ${ring}` }}>
      {body}
    </span>
  );
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 60) return "今";
  if (s < 3600) return `${Math.floor(s / 60)}分前`;
  if (s < 86400) return `${Math.floor(s / 3600)}時間前`;
  return `${Math.floor(s / 86400)}日前`;
}

const icons: Record<string, ReactNode> = {
  chat: <path d="M4 6.5A2.5 2.5 0 016.5 4h11A2.5 2.5 0 0120 6.5v8a2.5 2.5 0 01-2.5 2.5H10l-4.5 3.5V17A2.5 2.5 0 014 14.5z" />,
  habit: (
    <>
      <rect x="4" y="4" width="4.4" height="4.4" rx="1" />
      <rect x="9.8" y="4" width="4.4" height="4.4" rx="1" />
      <rect x="15.6" y="4" width="4.4" height="4.4" rx="1" />
      <rect x="4" y="9.8" width="4.4" height="4.4" rx="1" />
      <rect x="9.8" y="9.8" width="4.4" height="4.4" rx="1" />
      <rect x="4" y="15.6" width="4.4" height="4.4" rx="1" />
    </>
  ),
  dev: <path d="M8 7l-5 5 5 5M16 7l5 5-5 5" />,
  watch: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" />
    </>
  ),
  system: (
    <>
      <rect x="3" y="4" width="18" height="7" rx="1.5" />
      <rect x="3" y="13" width="18" height="7" rx="1.5" />
    </>
  ),
  todo: (
    <>
      <rect x="3.5" y="4" width="17" height="16" rx="2.5" />
      <path d="M7.5 9.5l1.6 1.6 3-3M7.5 15.5l1.6 1.6 3-3M14.5 10h3M14.5 16h3" />
    </>
  ),
  vault: (
    <>
      <path d="M12 3l7 3v5.5c0 4.2-2.9 7.6-7 9.5-4.1-1.9-7-5.3-7-9.5V6z" />
      <rect x="9" y="10.5" width="6" height="5" rx="1" />
      <path d="M10.5 10.5V9a1.5 1.5 0 013 0v1.5" />
    </>
  ),
  memo: (
    <>
      <path d="M6 3h9l4 4v14H6z" />
      <path d="M15 3v4h4M9 11h7M9 15h7M9 19h4" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M20 20l-4.2-4.2" />
    </>
  ),
  send: <path d="M5 12h14M13 6l6 6-6 6" />,
  // レポート用（マテリアルのアイコンに寄せた線画）
  insights: (
    <>
      <rect x="4" y="12" width="3.6" height="8" rx="1" />
      <rect x="10.2" y="5" width="3.6" height="15" rx="1" />
      <rect x="16.4" y="9" width="3.6" height="11" rx="1" />
    </>
  ),
  taskDone: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12.5l2.8 2.8L16.5 9.5" />
    </>
  ),
  trophy: (
    <>
      <path d="M7 4h10v5a5 5 0 01-10 0z" />
      <path d="M7 6H4a3 3 0 003 4M17 6h3a3 3 0 01-3 4M12 14v3M8 20h8M9 20l1-3h4l1 3" />
    </>
  ),
  bolt: <path d="M13 2L5 13h6l-1 9 8-11h-6z" />,
  sync: (
    <>
      <path d="M20 11a8 8 0 00-14.5-4.2M4 5v3.5h3.5" />
      <path d="M4 13a8 8 0 0014.5 4.2M20 19v-3.5h-3.5" />
    </>
  ),
  mail: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M3.5 7l8.5 6 8.5-6" />
    </>
  ),
  wifi: (
    <>
      <path d="M3 9.5a14 14 0 0118 0M6 13a9.5 9.5 0 0112 0M9.2 16.4a5 5 0 015.6 0" />
      <circle cx="12" cy="19.5" r="1" />
    </>
  ),
  calendar: (
    <>
      <rect x="3.5" y="5" width="17" height="15" rx="2" />
      <path d="M3.5 10h17M8 3v4M16 3v4M8 14h3" />
    </>
  ),
  hourglass: <path d="M6 3h12M6 21h12M7 3c0 5 5 6 5 9s-5 4-5 9M17 3c0 5-5 6-5 9s5 4 5 9" />,
  team: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3 19.5c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5" />
      <circle cx="17" cy="9" r="2.6" />
      <path d="M16.5 14.2c2.6.2 4.5 2.1 4.5 5" />
    </>
  ),
};

export function Icon({ name, size = 22 }: { name: keyof typeof icons; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
      {icons[name]}
    </svg>
  );
}

/** 画面の列の幅。スマホは 520px。タブレット・PC は画面いっぱいに使い（中は各画面が段組みにする）、とても広い画面だけ 1760px で止める */
export const COL = "mx-auto w-full max-w-[520px] md:max-w-none md:px-2 lg:px-4 2xl:max-w-[1760px]";
/** 下のメニューの数字。画面をまたいで1つを共有し、20秒おき（と画面に戻ったとき）に取り直す */
let badges: NavBadges = { home: 0 };
const badgeListeners = new Set<() => void>();
let badgeTimer: ReturnType<typeof setInterval> | null = null;
export const loadBadges = () =>
  fetch("/api/badges")
    .then((r) => (r.ok ? r.json() : null))
    .then((b: NavBadges | null) => {
      if (!b) return;
      badges = b;
      for (const fn of badgeListeners) fn();
    })
    .catch(() => {});
export function useBadges(): NavBadges {
  return useSyncExternalStore(
    (fn) => {
      badgeListeners.add(fn);
      if (!badgeTimer) {
        void loadBadges();
        badgeTimer = setInterval(loadBadges, 20_000);
        document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void loadBadges());
      }
      return () => void badgeListeners.delete(fn);
    },
    () => badges,
  );
}
export function Badge({ n }: { n: number }) {
  if (n <= 0) return null;
  return (
    <span className="absolute -right-2.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-pill bg-orange px-1 text-[10px] font-bold leading-none text-white tabular-nums">
      {n > 99 ? "99+" : n}
    </span>
  );
}

/** メニューの項目。名前は英語。上のバーの長押し（半円）には main のものだけ出す */
export const MENU: { href: string; to?: string; label: string; icon: string; main?: boolean; badge?: keyof NavBadges; match?: string[]; sub?: { href: string; label: string; match?: string; badge?: keyof NavBadges }[] }[] = [
  {
    href: "#/",
    label: "Tasks",
    icon: "todo",
    badge: "home",
    match: ["#/?", "#/todo/", "#/todos", "#/calendar", "#/search", "#/card/"],
    sub: [{ href: "#/", label: "List", match: "#/todo" }, { href: "#/calendar", label: "Calendar" }, { href: "#/search", label: "Search", match: "#/search" }],
  },
  { href: "#/vault", main: true, label: "Vault", icon: "vault" },
  { href: "#/memos", main: true, label: "Memos", icon: "memo", match: ["#/memo/"] },
  { href: "#/agent", label: "Agent", icon: "chat" },
  { href: "#/chat", label: "Chat", icon: "mail" },
  { href: "#/habits", label: "Habits", icon: "habit" },
  { href: "#/stats", label: "Stats", icon: "insights" },
  { href: "#/report", label: "Report", icon: "watch" },
  {
    href: "#/settings",
    label: "Settings",
    icon: "settings",
    match: ["#/system"],
    sub: [
      { href: "#/settings", label: "General" },
      { href: "#/settings?tab=agents", label: "Agents" },
      { href: "#/settings?tab=security", label: "Security" },
    ],
  },
];

export function Page({ title, right, children, current }: { title: string; right?: ReactNode; children: ReactNode; current: string }) {
  return (
    <div className="h-full overflow-hidden">
      <div className={`${COL} flex h-full flex-col`}>
        <header className="flex items-center justify-between px-5 pb-1 pt-3">
          <h1 className="m-0 text-[22px] font-bold">{title}</h1>
          {right}
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</main>
      </div>
    </div>
  );
}
