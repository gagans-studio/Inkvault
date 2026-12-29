// 統計（左のメニューの「統計」）: 期間の数字5つと1枚の累計グラフ、よく使ったタグ。習慣のチェックと草は習慣の画面（Habits.tsx）。
import { type ReactNode, useEffect, useState } from "react";
import { LoadError } from "./AutoRetry";
import type { Habit, HabitOverview, StatsRange, StatsReport } from "../shared/types";
import { StatsChart, cumulative } from "./stats-chart";
import { Skeleton } from "./loading";
import { json } from "./memo-light";
import { Page } from "./ui";
import { Card } from "./Habits";

const RANGES: { id: StatsRange; label: string }[] = [
  { id: "week", label: "今週" },
  { id: "month", label: "今月" },
  { id: "30d", label: "30日" },
];
const RANGE_KEY = "gh-stats-range";

function RangeTabs({ range, onChange }: { range: StatsRange; onChange: (r: StatsRange) => void }) {
  return (
    <div role="tablist" aria-label="期間" className="flex overflow-hidden rounded-lg border border-line text-[12px]">
      {RANGES.map((r) => (
        <button key={r.id} role="tab" aria-selected={range === r.id} onClick={() => onChange(r.id)} className={`min-h-8 border-l border-line px-2.5 first:border-l-0 ${range === r.id ? "bg-panel font-medium text-ink" : "text-mute hover:text-ink-2"}`}>
          {r.label}
        </button>
      ))}
    </div>
  );
}

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : null);

/** 上の数字（5つ）とグラフ */
function Overview({ r, habits }: { r: StatsReport; habits: Habit[] }) {
  const cum = cumulative(r);
  const last = cum[cum.length - 1] ?? { scope: r.openAtStart, done: 0 };
  const upto = r.days.filter((d) => d.day <= r.today);
  const sum = (k: "onTime" | "late" | "noDue" | "created" | "habits" | "memos") => upto.reduce((a, d) => a + d[k], 0);
  const onTime = sum("onTime");
  const late = sum("late");
  const remaining = last.scope - last.done;
  const habitRate = pct(sum("habits"), r.habitCount * upto.length);
  const longest = Math.max(0, ...habits.map((h) => h.streak));
  const rate = pct(last.done, last.scope);
  const onTimeRate = pct(onTime, onTime + late);
  const delta = remaining - r.openAtStart;
  return (
    <section aria-label="この期間" className="min-w-0 overflow-hidden rounded-xl border border-line bg-panel">
      <div className="flex items-center border-b border-line px-3.5 py-2 text-[12px] text-mute">
        <span className="font-mono tabular-nums">{r.from.slice(5).replace("-", "/")} – {r.to.slice(5).replace("-", "/")}</span>
      </div>
      <div className="grid grid-cols-2 border-b border-line md:grid-cols-5 [&>*]:border-line">
        <Kpi label="達成" value={<>{last.done}<small>/{last.scope}</small></>} bar={[[rate ?? 0, "bg-ink"]]} sub={`${rate ?? 0}%・作成 ${sum("created")}`} className="border-r border-b md:border-b-0" />
        <Kpi label="期限内" mark="bg-ring-lime" value={onTimeRate === null ? "—" : <>{onTimeRate}<small>%</small></>} bar={onTimeRate === null ? [] : [[onTimeRate, "bg-ring-lime"], [100 - onTimeRate, "bg-orange"]]} sub={`遅れ ${late}・期限切れ ${r.overdue}`} className="border-b md:border-b-0 md:border-r" />
        <Kpi label="残り" mark="dash" value={<>{remaining}<small className="ml-1.5">{delta > 0 ? `+${delta}` : delta < 0 ? `${delta}` : "±0"}</small></>} sub={`期間の始め ${r.openAtStart}`} className="border-r border-b md:border-b-0" />
        <Kpi label="習慣" mark="bg-ring-lime/60" value={habitRate === null ? "—" : <>{habitRate}<small>%</small></>} bar={habitRate === null ? [] : [[habitRate, "bg-ring-lime/60"]]} sub={longest ? `最長 ${longest}日連続` : "まだ連続なし"} className="border-b md:border-b-0 md:border-r" />
        <Kpi label="メモ" mark="bg-line-2" value={sum("memos")} sub={r.tags[0] ? `多いタグ #${r.tags[0].name}` : "—"} className="col-span-2 md:col-span-1" />
      </div>
      <div className="flex flex-wrap gap-x-3.5 gap-y-1 px-3.5 pt-2.5 text-[11px] text-mute">
        <Legend mark={<span className="inline-block w-3 border-t-2 border-ink" />}>完了（累計）</Legend>
        <Legend mark={<span className="inline-block w-3 border-t-[1.5px] border-dashed border-mute" />}>全体（累計）</Legend>
        <Legend mark={<span className="inline-block w-3 border-t-2 border-dotted border-mute" />}>目安</Legend>
        <Legend mark={<i className="size-2 rounded-sm bg-ring-lime" />}>期限内</Legend>
        <Legend mark={<i className="size-2 rounded-sm bg-orange" />}>遅れ</Legend>
        <Legend mark={<i className="size-2 rounded-sm bg-line-2" />}>期限なし</Legend>
      </div>
      <div className="px-1.5 pb-2 pt-1">
        <StatsChart r={r} />
      </div>
    </section>
  );
}

function Legend({ mark, children }: { mark: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {mark}
      {children}
    </span>
  );
}

function Kpi({ label, mark, value, bar = [], sub, className = "" }: { label: string; mark?: string; value: ReactNode; bar?: [number, string][]; sub: string; className?: string }) {
  return (
    <div className={`min-w-0 px-3.5 py-3 ${className}`}>
      <div className="flex items-center gap-1.5 text-[11.5px] text-mute">
        {mark === "dash" ? <span className="inline-block w-3 border-t-[1.5px] border-dashed border-mute" /> : mark && <i className={`size-2 rounded-sm ${mark}`} />}
        {label}
      </div>
      <div className="mt-1 font-mono text-[21px] font-medium tracking-tight tabular-nums text-ink [&_small]:text-[12.5px] [&_small]:font-normal [&_small]:text-mute">{value}</div>
      <div className={`mt-2 flex h-1 overflow-hidden rounded-pill ${bar.length ? "bg-chip" : ""}`}>{bar.map(([w, c], i) => <i key={i} className={`block h-full ${c}`} style={{ width: `${Math.max(0, Math.min(100, w))}%` }} />)}</div>
      <div className="mt-1.5 truncate text-[11px] text-mute">{sub}</div>
    </div>
  );
}

export function Stats() {
  const [range, setRangeState] = useState<StatsRange>(() => {
    try {
      const v = localStorage.getItem(RANGE_KEY);
      return v === "month" || v === "30d" ? v : "week";
    } catch {
      return "week";
    }
  });
  const setRange = (r: StatsRange) => {
    setRangeState(r);
    try {
      localStorage.setItem(RANGE_KEY, r);
    } catch {
      /* 覚えられないだけ */
    }
  };
  const [stats, setStats] = useState<StatsReport | null>(null);
  const [habits, setHabits] = useState<Habit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [bump, setBump] = useState(0);
  useEffect(() => {
    let live = true;
    fetch(`/api/stats?range=${range}`)
      .then((r) => json<StatsReport>(r))
      .then((x) => live && (setStats(x), setError(null)))
      .catch((e) => live && setError(String(e instanceof Error ? e.message : e)));
    return () => {
      live = false;
    };
  }, [range, bump]);
  // 習慣の最長連続日数（「習慣」の数字の下）に使う
  useEffect(() => {
    fetch("/api/habits")
      .then((r) => json<HabitOverview>(r))
      .then((x) => setHabits(x.habits))
      .catch(() => {});
  }, []);
  return (
    <Page title="統計" current="#/stats" right={<RangeTabs range={range} onChange={setRange} />}>
      <div className="mx-auto flex max-w-[1120px] flex-col gap-3 px-4 pb-8 pt-2">
        {error && <LoadError error={error} onRetry={() => setBump((x) => x + 1)} />}
        {!stats && !error && <Skeleton />}
        {stats && <Overview r={stats} habits={habits} />}
        {stats && stats.tags.length > 0 && (
          <Card title="よく使ったタグ" right="この期間">
            <div className="flex flex-wrap gap-1.5 px-3.5 py-3">
              {stats.tags.map((t) => (
                <a key={t.name} href={`#/memos?tag=${encodeURIComponent(t.name)}`} className="rounded-[7px] border border-line px-2 py-0.5 text-[12px] text-ink-2 no-underline hover:border-line-2 hover:text-ink">
                  <span className="text-mute">#</span>{t.name}<span className="ml-1.5 font-mono text-[10.5px] text-mute">{t.count}</span>
                </a>
              ))}
            </div>
          </Card>
        )}
      </div>
    </Page>
  );
}
