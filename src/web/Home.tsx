import { useEffect, useState } from "react";
import { type AppTask, type AppTaskList, type MemoList, type MemoSummary, hoursLabel, staleHours, type Snapshot } from "../shared/types";
import { fetchTaskList } from "./task-db";
import { MemoLink } from "./pjmenus";
import { openTaskMenu } from "./taskmenu";
import { useLongPress } from "./touch";
import { Avatar, COL, Icon, profileOf } from "./ui";
import { localDay } from "../shared/time";

const RING = { permission: "var(--color-ring-orange)", blocked: "var(--color-ring-orange)", review: "var(--color-ring-lime)", triage: "#8FB8FF", note: "#8FB8FF", confirm: "#B8A1FF", reply: "#B8A1FF", todo: "#B8A1FF" } as const;

/** 右の列の「今日・期限切れ」の1行。長押しでタスクのメニュー（一覧の行と同じ） */
function DueRow({ t, today, onChanged }: { t: AppTask; today: string; onChanged: () => void }) {
  const press = useLongPress(() => openTaskMenu(t, onChanged));
  return (
    <a href={`#/todo/${t.id}`} {...press} className="flex select-none items-baseline gap-2 rounded-lg px-2 py-1.5 text-ink no-underline [-webkit-touch-callout:none] hover:bg-chip">
      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{t.title}</span>
      <span className={`flex-none text-[11px] font-semibold ${t.due! < today ? "text-red-ink" : "text-orange-ink"}`}>{t.due! < today ? "期限切れ" : "今日"}</span>
    </a>
  );
}

/** 広い画面（xl 以上）の右の列: 今日・期限切れのタスク・最近のメモ */
function HomeAside({ snap }: { snap: Snapshot }) {
  const [memos, setMemos] = useState<MemoSummary[]>([]);
  const [due, setDue] = useState<AppTask[]>([]);
  const [tick, setTick] = useState(0);
  const reload = () => setTick((n) => n + 1);
  useEffect(() => {
    fetch("/api/memos")
      .then((r) => (r.ok ? r.json() : null))
      .then((l: MemoList | null) => l && setMemos(l.memos.slice(0, 6)))
      .catch(() => {});
  }, [tick]);
  // 今日まで・期限切れのタスク（やる・任せ中）。一覧が変わるたび（snap）に取り直す
  const today = localDay();
  useEffect(() => {
    fetchTaskList(new URLSearchParams({ status: "todo,doing" }))
      .then((l: AppTaskList) => setDue(l.tasks.filter((t) => t.due && t.due <= today)))
      .catch(() => {});
  }, [snap, today, tick]);
  return (
    <aside className="hidden w-[340px] flex-none flex-col gap-5 overflow-y-auto pr-4 xl:flex 2xl:w-[400px]" aria-label="今日のタスクと最近のメモ">
      <section className="flex flex-col gap-1">
        <div className="flex items-baseline px-1 text-[12px] font-semibold pl-label">
          今日・期限切れのタスク<a href="#/todos" className="ml-auto text-[11.5px] font-normal text-mute">すべて ›</a>
        </div>
        {due.length === 0 && <div className="px-1 text-[12.5px] text-mute">ありません</div>}
        {due.map((t) => (
          <DueRow key={t.id} t={t} today={today} onChanged={reload} />
        ))}
      </section>
      <section className="flex flex-col gap-1">
        <div className="flex items-baseline px-1 text-[12px] font-semibold pl-label">
          最近のメモ<a href="#/memos" className="ml-auto text-[11.5px] font-normal text-mute">すべて ›</a>
        </div>
        {memos.length === 0 && <div className="px-1 text-[12.5px] text-mute">まだありません</div>}
        {memos.map((m) => (
          <MemoLink key={m.id} m={m} onChanged={reload} className="flex flex-col rounded-lg px-2 py-1.5 text-ink no-underline hover:bg-chip">
            <span className="truncate text-[13px] font-semibold">{m.title}</span>
            <span className="truncate text-[11.5px] text-mute">{[m.project, ...m.tags.map((t) => `#${t}`)].filter(Boolean).join(" ") || m.excerpt}</span>
          </MemoLink>
        ))}
      </section>
    </aside>
  );
}

/** Inbox の1行: アバター・題・状態・待ち時間。カードはこの1本だけ（上の丸い列は無い） */
function InboxRow({ c, snap, dim }: { c: Snapshot["cards"][number]; snap: Snapshot; dim?: boolean }) {
  const p = profileOf(snap.agents, c.agent);
  const h = dim ? Math.floor((Date.now() - c.createdAt) / 3600_000) : staleHours(c);
  const age = h === null ? null : h < 1 ? { short: "<1h", long: "1時間未満" } : hoursLabel(h);
  return (
    <a href={`#/card/${encodeURIComponent(c.key)}`} className={`flex items-start gap-2.5 rounded-xl border border-line bg-panel px-3 py-2.5 text-ink no-underline hover:border-line-2 ${dim ? "opacity-60" : ""}`}>
      <Avatar p={p} size={32} ring={dim ? "var(--color-line-2)" : RING[c.kind]} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="line-clamp-2 text-[13.5px] font-semibold leading-snug">{c.title}</span>
        <span className="flex items-baseline gap-1.5 text-[11px] text-mute">
          <span>{dim ? "あとで" : c.statusLabel}</span>
          <span>· {p.name}</span>
          {c.source && c.source !== "app" ? <span>· {c.source}</span> : null}
          {age && <span className={`ml-auto flex-none tabular-nums ${!dim && staleHours(c) !== null ? "font-semibold text-red-ink" : ""}`} aria-label={`${age.long}待ち`}>{age.short}</span>}
        </span>
      </span>
    </a>
  );
}

/** Inbox（エージェントや自動の取り込みから届いた、判断待ちのもの）。「あとで」に伏せたものは下に畳む */
function InboxList({ snap }: { snap: Snapshot }) {
  const later = snap.snoozed ?? [];
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-4 pb-4 pt-2" aria-label="Inbox">
      <div className="flex items-baseline px-1 text-[12px] font-semibold pl-label">
        Inbox<span className="ml-auto tabular-nums">{snap.cards.length}</span>
      </div>
      {snap.cards.length === 0 && <div className="px-1 text-[12.5px] text-mute">ありません</div>}
      {snap.cards.map((c) => (
        <InboxRow key={c.key} c={c} snap={snap} />
      ))}
      {later.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer px-1 text-[12px] font-semibold pl-label">あとで（{later.length}）</summary>
          <div className="mt-1.5 flex flex-col gap-1.5">
            {later.map((c) => (
              <InboxRow key={c.key} c={c} snap={snap} dim />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

export function Home({ snap }: { snap: Snapshot | null; online: boolean }) {
  return (
    <div className="h-full">
      <div className={`${COL} flex h-full min-h-0 gap-4`}>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{snap && <InboxList snap={snap} />}</div>
        {/* 広い画面: 右に今日のタスクと最近のメモ */}
        {snap && <HomeAside snap={snap} />}
      </div>
    </div>
  );
}
