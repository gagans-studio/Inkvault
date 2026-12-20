// 定期報告: cron などの見回りの結果を、1枚ずつ読んで既読にする（#/watch, #/watch/<id>）。
// 広い画面は左に一覧・右に中身。スマホは一覧から1枚を開く。開いたら既読にする（未読に戻せる）。
import { useCallback, useEffect, useMemo, useState } from "react";
import type { CronJobStat, CronReport, CronReportStatus, CronReportSummary } from "../shared/types";
import { Author } from "./author";
import { Skeleton } from "./loading";
import { json } from "./memo-light";
import { RichText } from "./markdown";
import { IconButton } from "./sheet";
import { toast } from "./touch";
import { Nav, RAIL, COL, ago, loadBadges } from "./ui";

interface WatchList {
  reports: CronReportSummary[];
  jobs: CronJobStat[];
  unread: number;
}

const STATUS: Record<CronReportStatus, { label: string; cls: string }> = {
  ok: { label: "異常なし", cls: "bg-chip text-ink-2" },
  warn: { label: "要確認", cls: "bg-yellow-soft text-yellow-ink" },
  fail: { label: "失敗", cls: "bg-red-soft text-red-ink" },
  silent: { label: "報告なし", cls: "bg-chip text-mute" },
};

/** 何日読まれていないか（未読が溜まっているジョブの目印） */
const STALE_MS = 3 * 86_400_000;

type Filter = "unread" | "alert" | "all";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "unread", label: "未読" },
  { id: "alert", label: "要確認・失敗" },
  { id: "all", label: "すべて" },
];

function StatusPill({ s }: { s: CronReportStatus }) {
  return <span className={`inline-flex flex-none items-center rounded-pill px-2 py-0.5 text-[10.5px] font-semibold ${STATUS[s].cls}`}>{STATUS[s].label}</span>;
}

/** 一覧の1行 */
function Row({ r, current }: { r: CronReportSummary; current: boolean }) {
  return (
    <a href={`#/watch/${r.id}`} aria-current={current ? "page" : undefined} className={`mx-2 flex min-w-0 items-start gap-2.5 rounded-lg px-2.5 py-2.5 text-ink no-underline ${current ? "bg-chip" : "hover:bg-chip/60"}`}>
      <span aria-label={r.readAt ? "既読" : "未読"} className={`mt-1.5 size-2 flex-none rounded-full ${r.readAt ? "bg-transparent" : "bg-orange"}`} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-[11px] text-mute">
          <Author a={r.author} size={16} />
          <span className="min-w-0 flex-1 truncate">{r.job}</span>
          <span className="flex-none tabular-nums">{ago(r.runAt)}</span>
        </span>
        <span className={`line-clamp-2 break-words text-[13.5px] leading-snug ${r.readAt ? "text-ink-2" : "font-semibold"}`}>{r.title}</span>
        {(r.status !== "ok" || r.excerpt) && (
          <span className="flex items-start gap-1.5">
            {r.status !== "ok" && <StatusPill s={r.status} />}
            <span className="line-clamp-1 min-w-0 break-words text-[12px] text-mute">{r.excerpt}</span>
          </span>
        )}
      </span>
    </a>
  );
}

/** ジョブの帯: 押すとそのジョブだけに絞る。未読が溜まったまま・長く動いていないものを目立たせる */
function Jobs({ jobs, job, onPick }: { jobs: CronJobStat[]; job: string | null; onPick: (j: string | null) => void }) {
  if (jobs.length === 0) return null;
  const now = Date.now();
  return (
    <div className="flex gap-1.5 overflow-x-auto px-4 pb-2 [scrollbar-width:none]" role="group" aria-label="ジョブ">
      <button onClick={() => onPick(null)} className={`flex-none rounded-pill border px-3 py-1.5 text-[12px] ${job === null ? "border-ink bg-ink font-semibold text-paper" : "border-line bg-panel text-ink-2"}`}>すべてのジョブ</button>
      {jobs.map((j) => {
        const on = job === j.job;
        const stale = j.unread > 0 && now - (j.lastReadAt ?? 0) > STALE_MS;
        return (
          <button key={j.job} onClick={() => onPick(on ? null : j.job)} title={`最後 ${ago(j.lastAt)}・${STATUS[j.lastStatus].label}${stale ? "・読まれていない" : ""}`} className={`flex max-w-[16rem] flex-none items-center gap-1.5 rounded-pill border px-3 py-1.5 text-[12px] ${on ? "border-ink bg-ink font-semibold text-paper" : stale || j.alerts > 0 ? "border-red-ink/40 bg-panel text-ink" : "border-line bg-panel text-ink-2"}`}>
            <span className="truncate">{j.job}</span>
            {j.unread > 0 && <span className={`flex-none rounded-pill px-1.5 text-[10.5px] font-bold tabular-nums ${on ? "bg-paper/25" : j.alerts > 0 ? "bg-red-soft text-red-ink" : "bg-orange text-paper"}`}>{j.unread}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** 1枚の中身。開いたら既読にする */
function Detail({ id, list, reload }: { id: number; list: CronReportSummary[]; reload: () => void }) {
  const [r, setR] = useState<CronReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setR(null);
    setError(null);
    fetch(`/api/watch/${id}`)
      .then((res) => json<CronReport>(res))
      .then(async (x) => {
        if (!alive) return;
        setR(x);
        if (!x.readAt) {
          const done = await fetch(`/api/watch/${id}/read`, { method: "POST" }).then((res) => (res.ok ? (res.json() as Promise<CronReport>) : null)).catch(() => null);
          if (done && alive) {
            setR(done);
            reload();
            void loadBadges();
          }
        }
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // 一覧の並びでの前後。次の未読があればそこへ
  const at = list.findIndex((x) => x.id === id);
  const newer = at > 0 ? list[at - 1] : null;
  const older = at >= 0 && at < list.length - 1 ? list[at + 1] : null;
  const nextUnread = list.find((x) => !x.readAt && x.id !== id);

  const unread = async () => {
    const res = await fetch(`/api/watch/${id}/unread`, { method: "POST" });
    if (res.ok) {
      setR(await res.json());
      reload();
      void loadBadges();
      toast("未読に戻した");
    }
  };
  const toTask = async () => {
    if (!r) return;
    const res = await fetch("/api/apptasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: `${r.job}: ${r.title}`.slice(0, 80), body: `${r.excerpt}\n\n（定期報告 #${r.id} より: ${location.origin}/#/watch/${r.id}）` }),
    });
    toast(res.ok ? "タスクにした" : `できなかった: HTTP ${res.status}`, res.ok ? "ok" : "error");
  };
  const toMemo = async () => {
    if (!r) return;
    const res = await fetch("/api/memos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: `${r.job} ${new Date(r.runAt).toLocaleDateString("ja-JP")}`, body: r.body, tags: ["定期報告"] }),
    });
    if (res.ok) {
      const m = (await res.json()) as { id: number };
      toast("メモにした");
      location.hash = `#/memo/${m.id}`;
    } else toast(`できなかった: HTTP ${res.status}`, "error");
  };

  if (error) return <div className="m-4 rounded-xl bg-chip p-3 text-[13px]">読めなかった: {error}</div>;
  if (!r) return <Skeleton />;
  const nav = "flex min-h-10 flex-1 items-center justify-center rounded-pill border border-line px-3 text-[12.5px] font-semibold text-ink no-underline disabled:opacity-40";
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-6 [overflow-wrap:anywhere] md:px-8">
        <div className="mx-auto w-full max-w-[820px]">
          <div className="flex items-center gap-2 pt-2 text-[12px] text-mute">
            <Author a={r.author} size={22} name className="font-semibold text-ink" />
            <span>·</span>
            <span className="min-w-0 truncate">{r.job}</span>
            <StatusPill s={r.status} />
          </div>
          <h2 className="m-0 mt-2 break-words text-[20px] font-bold leading-snug">{r.title}</h2>
          <div className="pb-3 pt-1 text-[11.5px] text-mute">{new Date(r.runAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}（{ago(r.runAt)}）{r.readAt ? ` · 既読 ${ago(r.readAt)}` : ""}</div>
          <div className="text-[14px] leading-relaxed text-ink">{r.body.trim() ? <RichText text={r.body} /> : <span className="text-mute">（本文なし）</span>}</div>
        </div>
      </div>
      <div className="mx-auto flex w-full max-w-[820px] flex-col gap-2 px-4 pb-[max(env(safe-area-inset-bottom),12px)] pt-2 md:px-8">
        <div className="flex gap-2">
          <button onClick={() => void toTask()} className={nav}>タスクにする</button>
          <button onClick={() => void toMemo()} className={nav}>メモにする</button>
          <button onClick={() => void unread()} className={nav}>未読に戻す</button>
        </div>
        <div className="flex gap-2">
          <a href={newer ? `#/watch/${newer.id}` : undefined} aria-disabled={!newer} className={`${nav} ${newer ? "" : "pointer-events-none opacity-40"}`}>‹ 新しい</a>
          {nextUnread && <a href={`#/watch/${nextUnread.id}`} className="flex min-h-10 flex-[2] items-center justify-center rounded-pill bg-ink px-3 text-[12.5px] font-bold text-paper no-underline">次の未読 ›</a>}
          <a href={older ? `#/watch/${older.id}` : undefined} aria-disabled={!older} className={`${nav} ${older ? "" : "pointer-events-none opacity-40"}`}>古い ›</a>
        </div>
      </div>
    </div>
  );
}

export function Watch({ id }: { id: number | null }) {
  const [data, setData] = useState<WatchList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("unread");
  const [job, setJob] = useState<string | null>(null);
  const load = useCallback(() => {
    // 絞り込みはこちらでかける（ジョブの数字は全体のまま）。多めに取る
    fetch("/api/watch?limit=200", { cache: "no-store" })
      .then((r) => json<WatchList>(r))
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);

  // 開いている1枚は、既読にしたあとも一覧に残す（読んでいる最中に消えないように）
  const shown = useMemo(() => {
    const all = data?.reports ?? [];
    return all.filter((r) => (job ? r.job === job : true) && (filter === "all" ? true : filter === "alert" ? r.status === "warn" || r.status === "fail" : !r.readAt || r.id === id));
  }, [data, filter, job, id]);

  const readAll = async () => {
    const res = await fetch("/api/watch/read-all", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ job: job ?? undefined }) });
    if (res.ok) {
      toast(job ? `「${job}」をすべて既読にした` : "すべて既読にした");
      load();
      void loadBadges();
    }
  };

  const list = (
    <div className={`flex min-h-0 min-w-0 flex-col ${id ? "hidden lg:flex lg:w-[380px] lg:flex-none lg:border-r lg:border-line" : "flex-1"}`}>
      <div className="flex items-center gap-1.5 px-4 pb-2">
        <div role="tablist" aria-label="絞り込み" className="flex min-w-0 flex-1 gap-1 rounded-pill bg-chip p-0.5 text-[12px]">
          {FILTERS.map((f) => (
            <button key={f.id} role="tab" aria-selected={filter === f.id} onClick={() => setFilter(f.id)} className={`min-w-0 flex-1 truncate rounded-pill px-2 py-1.5 ${filter === f.id ? "bg-panel font-semibold text-ink shadow-sm" : "text-ink-2"}`}>
              {f.label}{f.id === "unread" && data ? ` ${data.unread}` : ""}
            </button>
          ))}
        </div>
        <button onClick={() => void readAll()} disabled={!data || data.unread === 0} className="flex-none rounded-pill px-3 py-1.5 text-[12px] font-semibold text-ink-2 hover:bg-chip disabled:opacity-40">すべて既読</button>
      </div>
      {data && <Jobs jobs={data.jobs} job={job} onPick={setJob} />}
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        {!data && !error && <Skeleton />}
        {error && <div className="m-4 rounded-xl bg-chip p-3 text-[13px]">読めなかった: {error}</div>}
        {data && shown.length === 0 && (
          <div className="px-5 py-8 text-center text-[13px] text-mute">{filter === "unread" ? "未読の報告はありません 🎉" : "該当する報告はありません"}</div>
        )}
        {shown.map((r) => (
          <Row key={r.id} r={r} current={r.id === id} />
        ))}
      </div>
    </div>
  );

  return (
    <div className={`h-dvh overflow-hidden ${RAIL}`}>
      <div className={`${COL} flex h-full flex-col`}>
        <header className="flex items-center gap-2 px-5 pb-2 pt-[max(env(safe-area-inset-top),18px)]">
          {id && <a href="#/watch" aria-label="一覧へ" className="-ml-2 flex size-10 items-center justify-center text-ink-2 lg:hidden"><span aria-hidden="true" className="text-[22px] leading-none">‹</span></a>}
          <h1 className="m-0 text-[22px] font-bold">定期報告</h1>
          <span className="ml-auto flex items-center gap-1">
            <IconButton name="insights" label="今日のレポート" href="#/report" />
          </span>
        </header>
        <div className="flex min-h-0 flex-1">
          {list}
          {id && <Detail key={id} id={id} list={shown} reload={load} />}
          {!id && (
            <div className="hidden min-w-0 flex-1 items-center justify-center text-[13px] text-mute lg:flex">左から1枚選ぶと、ここに中身が出ます</div>
          )}
        </div>
        <Nav current="#/" />
      </div>
    </div>
  );
}
