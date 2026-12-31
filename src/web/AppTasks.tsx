// タスク: 最初の画面。上から AI working → Unread → Done today（あれば・畳む）→ プロジェクトで絞る → タスクカード（Today / This week / This month / No deadline の文字で区切る。見直しが先頭）→ 下に常に出ているすぐ追加の欄。
// AI working・Unread・各区切りは、中身が無ければ出さない。
// 状態は Todo と Done の2つ。未読（まだ開いていない）はカードの印で見せる。完了したものは別のページ（#/?s=done）。
// 広い画面では一覧と中身を左右に並べる。見回りが登録したもの（メール・Beeper・ops）も、画面で足したものも同じ一覧。
import { useCallback, useEffect, useRef, useState } from "react";
import { LoadError } from "./AutoRetry";
import type { AppTask, AppTaskList, Snapshot } from "../shared/types";
import { FolderIcon } from "./memo-light";
import { createTask, fetchTaskList, patchTask, taskSync, TaskSyncBadge } from "./task-db";
import { Glyph, IconButton } from "./sheet";
import { DueSheet, ProjectSheet } from "./QuickPickers";
import { ProjectChips } from "./ProjectChips";
import { dueShort } from "../shared/due-presets";
import { needsReview, setWaitingApproval, topLevel, TaskNode } from "./TaskRow";
import { TaskDetail } from "./TaskDetail";
import { Skeleton } from "./loading";
import { localDay, tzOffsetMs } from "../shared/time";
import { groupTasks, HOME_GROUP_LABEL, type HomeGroup } from "../shared/task-groups";

function hashParams(): URLSearchParams {
  return new URLSearchParams(location.hash.split("?")[1] ?? "");
}

function listHref(p: URLSearchParams, id?: number | null) {
  const s = p.toString();
  return `${id ? `#/todo/${id}` : "#/"}${s ? `${id ? "?" : "?"}${s}` : ""}`;
}

/** 今日の 0 時（ms。アプリのタイムゾーン）。「今日 Done にしたもの」の境目 */
export function startOfToday(now = Date.now()): number {
  const off = tzOffsetMs(now);
  return Math.floor((now + off) / 86_400_000) * 86_400_000 - off;
}

/** 日付（YYYY-MM-DD）を n 日ずらす */
const plusDays = (n: number) => localDay(Date.now() + n * 86_400_000);

/** 見直しの日が来たタスクの選び方: 期限をつける・寝かせる（1週間・1か月・3か月） */
function ReviewActions({ t, onChanged }: { t: AppTask; onChanged: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const act = (f: Parameters<typeof patchTask>[1]) =>
    patchTask(t.id, f)
      .then(onChanged)
      .catch((e) => setErr(String(e instanceof Error ? e.message : e)));
  const btn = "flex h-8 flex-none items-center whitespace-nowrap rounded-pill border border-line px-2.5 text-[12px] text-ink-2 hover:border-ink";
  return (
    <div className="mx-4 mb-1 -mt-0.5 flex flex-wrap items-center gap-1.5 pl-[52px]">
      <label className={`${btn} relative cursor-pointer`}>
        期限をつける
        <input type="date" aria-label={`「${t.title}」の期限`} min={localDay()} onChange={(e) => e.target.value && void act({ due: e.target.value })} className="absolute inset-0 size-full cursor-pointer opacity-0" />
      </label>
      <button onClick={() => void act({ sleepUntil: plusDays(7) })} className={btn}>1週間寝かせる</button>
      <button onClick={() => void act({ sleepUntil: plusDays(30) })} className={btn}>1か月</button>
      <button onClick={() => void act({ sleepUntil: plusDays(90) })} className={btn}>3か月</button>
      {err && <span className="text-[11px] text-orange-ink" role="alert">{err}</span>}
    </div>
  );
}

/** 一覧の区切り（文字だけ）。AI working は赤系の点滅、Unread は背景色で目立たせる（styles.css の gh-working / gh-unread） */
function GroupHead({ g, n, list }: { g: HomeGroup; n: number; list: React.ReactNode }) {
  return (
    <section className={`pt-1 ${g === "working" ? "gh-working" : g === "unread" ? "gh-unread" : g === "unreply" ? "gh-unreply" : ""}`} aria-label={HOME_GROUP_LABEL[g]} data-group={g}>
      <div className="flex items-center gap-1.5 px-5 pb-1 pt-1.5 text-[11px] font-semibold tracking-wide pl-label">
        {g === "working" && <span className="size-1.5 flex-none animate-pulse rounded-full bg-approve" aria-hidden="true" />}
        {HOME_GROUP_LABEL[g]}
        <span className="tabular-nums">{n}</span>
      </div>
      {list}
    </section>
  );
}

/** すぐ足す欄（いつも下に出す）。プロジェクトと期限はアイコンで、押すとポップアップから選ぶ。キーボードの確定キーに頼らず、＋を押せば足せる */
function Composer({ projects, project, setProject, due, setDue, value, onChange, onAdd, inputRef }: { projects: string[]; project: string; setProject: (p: string) => void; due: string | null; setDue: (d: string | null) => void; value: string; onChange: (v: string) => void; onAdd: () => void; inputRef: React.RefObject<HTMLInputElement | null> }) {
  const [pop, setPop] = useState<"project" | "due" | null>(null);
  const today = localDay();
  const icon = (on: boolean) => `relative flex size-10 flex-none items-center justify-center rounded-full ${on ? "bg-lime-soft text-lime-ink" : "bg-chip text-mute"}`;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onAdd();
      }}
      aria-label="タスクをすぐ追加"
      className="flex flex-none items-center gap-1.5 border-t border-line bg-ground px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2"
    >
      {/* 押してもキーボードを閉じない（続けて足せるように） */}
      <button type="button" onPointerDown={(e) => e.preventDefault()} onClick={() => setPop("project")} aria-label={`プロジェクト: ${project || "なし"}`} title={project || "プロジェクトなし"} className={icon(!!project)}>
        <FolderIcon size={18} />
      </button>
      <button type="button" onPointerDown={(e) => e.preventDefault()} onClick={() => setPop("due")} aria-label={`期限: ${due ?? "なし"}`} title={due ?? "期限なし"} className={icon(!!due)}>
        <Glyph name="calendar" size={18} />
        {due && <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-pill bg-ink px-1.5 text-[9.5px] font-semibold leading-[14px] text-paper">{dueShort(due, today)}</span>}
      </button>
      <input ref={inputRef} value={value} onChange={(e) => onChange(e.target.value)} enterKeyHint="done" aria-label="タスクを追加" placeholder="タスクを追加" className="h-10 min-w-0 flex-1 rounded-lg border border-line-2 bg-panel px-3 text-[14px] text-ink outline-none placeholder:text-mute focus:border-ink" />
      <button type="submit" aria-label="追加" onPointerDown={(e) => e.preventDefault()} className="flex size-10 flex-none items-center justify-center rounded-full bg-ink text-paper">
        <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
      </button>
      {pop === "project" && <ProjectSheet projects={projects} value={project} onPick={setProject} onClose={() => setPop(null)} />}
      {pop === "due" && <DueSheet value={due} onPick={setDue} onClose={() => setPop(null)} />}
    </form>
  );
}

/** 完了したタスクのページ（#/?s=done）。完了した日ごとに並べる */
function DonePage({ snap, id }: { snap: Snapshot | null; id: number | null }) {
  const [list, setList] = useState<AppTaskList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bump, setBump] = useState(0);
  const reload = useCallback(() => setBump((x) => x + 1), []);
  useEffect(() => {
    fetchTaskList(new URLSearchParams({ status: "done", sort: "updated" }))
      .then((l) => (setList(l), setError(null)))
      .catch((e) => setError(String(e instanceof Error ? e.message : e)));
  }, [bump, snap]);
  const toggle = async (t: AppTask) => {
    await patchTask(t.id, { status: "todo" }).catch((e) => setError(String(e instanceof Error ? e.message : e)));
    reload();
  };
  const days = new Map<string, AppTask[]>();
  for (const t of list?.tasks ?? []) {
    const d = localDay(t.decidedAt ?? t.updatedAt);
    days.set(d, [...(days.get(d) ?? []), t]);
  }
  const lp = hashParams();
  return (
    <div className={`flex min-h-0 min-w-0 flex-col ${id ? "hidden lg:flex" : "flex"} lg:w-[440px] lg:flex-none lg:border-r lg:border-line 2xl:w-[520px]`}>
      <div className="flex items-center gap-1.5 px-4 pb-2 pt-3">
        <a href="#/" aria-label="タスクへ戻る" className="-ml-2 flex size-9 flex-none items-center justify-center text-ink-2">
          <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
        </a>
        <h1 className="m-0 min-w-0 flex-1 truncate text-[22px] font-bold">完了したタスク</h1>
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-6">
        {error && <LoadError className="mx-4 mt-2" error={error} onRetry={reload} />}
        {!list && !error && <Skeleton />}
        {list && list.tasks.length === 0 && <div className="px-6 pt-12 text-center text-sm text-mute">完了したタスクはありません</div>}
        {[...days].map(([d, ts]) => (
          <section key={d} className="pt-3">
            <div className="flex items-center gap-1.5 px-5 pb-1 text-[11px] font-semibold tracking-wide pl-label">
              {d === localDay() ? "今日" : `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`}
              <span className="tabular-nums">{ts.length}</span>
            </div>
            <ul className="m-0 list-none p-0">
              {topLevel(ts, list?.tasks).map((t) => (
                <TaskNode key={t.id} t={t} selectedId={id} href={(x) => listHref(lp, x.id)} onToggle={toggle} onChanged={reload} snap={snap} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

export function TasksScreen({ snap, id }: { snap: Snapshot | null; id: number | null }) {
  const params = hashParams();
  const isDone = params.get("s") === "done";
  /** 絞り込みのプロジェクト（1つ）。無ければすべて */
  const project = params.get("project");
  const [list, setList] = useState<AppTaskList | null>(null);
  const [doneToday, setDoneToday] = useState<AppTask[]>([]);
  /** いまエージェントが返事をしているタスク（AI working） */
  const [working, setWorking] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  /** 追加するときのプロジェクト。絞り込み中はそのプロジェクトが初期値 */
  const [addProject, setAddProject] = useState(project ?? "");
  /** 追加するときの期限（YYYY-MM-DD）。足したら外す */
  const [addDue, setAddDue] = useState<string | null>(null);
  const addRef = useRef<HTMLInputElement>(null);
  /** すぐ追加の欄で選べるプロジェクト（開いているタスクが無いものも含む全部） */
  const [allProjects, setAllProjects] = useState<string[]>([]);
  useEffect(() => {
    fetch("/api/projects-settings")
      .then((r) => r.json() as Promise<{ projects: { name: string }[] }>)
      .then((x) => setAllProjects(x.projects.map((p) => p.name)))
      .catch(() => {});
  }, []);
  const [bump, setBump] = useState(0);
  const reload = useCallback(() => setBump((x) => x + 1), []);

  useEffect(() => setAddProject(project ?? ""), [project]);

  useEffect(() => {
    if (isDone) return;
    const p = new URLSearchParams({ status: "todo" });
    if (project !== null) p.append("projects", project);
    fetchTaskList(p)
      .then((l) => (setList(l), setError(null)))
      .catch((e) => setError(String(e instanceof Error ? e.message : e)));
    // 今日 Done にしたもの（プロジェクトの絞り込みに関係なく、全部）
    fetchTaskList(new URLSearchParams({ status: "done", sort: "updated", doneFrom: String(startOfToday()) }))
      .then((l) => setDoneToday(l.tasks.filter((t) => (t.decidedAt ?? t.updatedAt) >= startOfToday())))
      .catch(() => setDoneToday([]));
  }, [isDone, project, bump, snap]); // eslint-disable-line react-hooks/exhaustive-deps
  // AI が動いているかは、画面を開いている間、数秒ごとに見る（返事が終われば区切りから消える。終わった直後は未読として一覧に残る）
  useEffect(() => {
    if (isDone) return;
    let stop = false;
    let last = "";
    const poll = () =>
      fetch("/api/task-chat/working")
        .then((r) => r.json() as Promise<{ ids?: number[]; waiting?: number[] }>)
        .then((x) => {
          if (stop) return;
          const ids = (x.ids ?? []).filter((n) => Number.isSafeInteger(n));
          const key = ids.join(",");
          setWorking(new Set(ids));
          setWaitingApproval((x.waiting ?? []).filter((n) => Number.isSafeInteger(n)));
          // 動いていたものが終わったら、未読の印を取り直す
          if (last && key !== last && ids.length < last.split(",").filter(Boolean).length) reload();
          last = key;
        })
        .catch(() => {});
    void poll();
    const t = setInterval(() => void poll(), 4000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [isDone, reload]);
  useEffect(() => taskSync.onEvent((e) => e.type === "synced" && reload()), [reload]);
  useEffect(() => {
    addEventListener("inkvault-task-read", reload);
    return () => removeEventListener("inkvault-task-read", reload);
  }, [reload]);

  const go = (k: string, v: string | null) => {
    const p = hashParams();
    if (v === null) p.delete(k);
    else p.set(k, v);
    location.hash = listHref(p, id);
  };

  const toggle = async (t: AppTask) => {
    const done = t.status === "done";
    await patchTask(t.id, { status: done ? "todo" : "done" }).catch((e) => setError(String(e instanceof Error ? e.message : e)));
    reload();
  };

  const add = async () => {
    const title = adding.trim();
    if (!title) return;
    try {
      const t = await createTask({ title, project: addProject || null, due: addDue });
      setAdding("");
      setAddDue(null);
      reload();
      // 広い画面では足したものを右に開く
      if (matchMedia("(min-width: 1024px)").matches) location.hash = listHref(hashParams(), t.id);
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    }
  };

  if (isDone)
    return (
      <div className="h-full">
        <div className="mx-auto flex h-full w-full max-w-[520px] flex-col md:max-w-none 2xl:max-w-[1760px]">
          <div className="flex min-h-0 flex-1">
            <DonePage snap={snap} id={id} />
            {id ? <TaskDetail key={id} id={id} snap={snap} onChanged={reload} onBack={() => (location.hash = listHref(hashParams(), null))} /> : <div className="hidden flex-1 items-center justify-center text-sm text-mute lg:flex">タスクを選ぶと、ここに中身が出ます</div>}
          </div>
        </div>
      </div>
    );

  const all = list?.tasks ?? [];
  // 見直し（期日の無いまま日が来たもの）を先頭に。残りは期日順（サーバーが期日の近い順に並べて返す。期日なしは後ろ）
  const groups = groupTasks(topLevel(all, all), { working, isReview: (t) => needsReview(t) });
  const groupOf = (g: HomeGroup) => groups.find((x) => x.group === g)?.tasks ?? [];
  const aiWorking = groupOf("working");
  const unreadTasks = groupOf("unread");
  const unreplyTasks = groupOf("unreply");
  const review = groupOf("review");
  const dated = groups.filter((x) => x.group !== "working" && x.group !== "unread" && x.group !== "unreply" && x.group !== "review");
  const names = (list?.projects ?? []).map((p) => p.name);
  const projectNames = project && !names.includes(project) ? [project, ...names] : names;
  const lp = hashParams();
  const node = (t: AppTask) => <TaskNode key={t.id} t={t} selectedId={id} href={(x) => listHref(lp, x.id)} onToggle={toggle} onChanged={reload} snap={snap} />;

  const listPane = (
    <div className={`flex min-h-0 min-w-0 flex-col ${id ? "hidden lg:flex" : "flex"} lg:w-[440px] lg:flex-none lg:border-r lg:border-line 2xl:w-[520px]`}>
      <div className="flex items-center gap-3 px-4 pb-1 empty:hidden"><TaskSyncBadge /></div>
      <div className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-6">
        {error && <LoadError className="mx-4 mt-2" error={error} onRetry={reload} />}
        {/* 0. AI working（いまエージェントが動いているもの）→ Unread（まだ見ていない・AI の新しい動きがあるもの）。どちらも Done today より上。無ければ出さない */}
        {aiWorking.length > 0 && <GroupHead g="working" n={aiWorking.length} list={<ul className="m-0 list-none p-0">{aiWorking.map(node)}</ul>} />}
        {unreadTasks.length > 0 && <GroupHead g="unread" n={unreadTasks.length} list={<ul className="m-0 list-none p-0">{unreadTasks.map(node)}</ul>} />}
        {unreplyTasks.length > 0 && <GroupHead g="unreply" n={unreplyTasks.length} list={<ul className="m-0 list-none p-0">{unreplyTasks.map(node)}</ul>} />}
        {/* 1. Done today（あれば。畳んでおく） */}
        {doneToday.length > 0 && (
          <details className="mx-2 mb-1 rounded-lg">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-[12px] font-semibold pl-label">
              <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
              Done today<span className="tabular-nums">{doneToday.length}</span>
              <a href="#/?s=done" className="ml-auto text-[11.5px] font-normal text-mute">完了したタスクすべて ›</a>
            </summary>
            <ul className="m-0 list-none p-0">{topLevel(doneToday).map(node)}</ul>
          </details>
        )}
        {doneToday.length === 0 && (
          <div className="flex justify-end px-5"><a href="#/?s=done" className="text-[11.5px] text-mute">完了したタスク ›</a></div>
        )}
        {/* 2. プロジェクトで絞る（絵文字つき。ネストは束に畳む） */}
        <ProjectChips names={projectNames} counts={new Map((list?.projects ?? []).map((x) => [x.name, x.count]))} total={list ? list.counts.todo : null} value={project} onChange={(p) => go("project", p)} />
        {/* 3. タスクカード（期日順） */}
        {!list && !error && <Skeleton />}
        {list && all.length === 0 && <div className="px-6 pt-12 text-center text-sm text-mute">{project !== null ? "このプロジェクトのタスクはありません" : "タスクはありません。下の欄から足せます"}</div>}
        {review.length > 0 && (
          <section className="pt-1" aria-label="見直し">
            <div className="flex items-center gap-1.5 px-5 pb-1 text-[11px] font-semibold tracking-wide text-orange-ink">見直し<span className="tabular-nums">{review.length}</span><span className="font-normal text-mute">期日がないまま日が来ました</span></div>
            <ul className="m-0 list-none p-0">
              {review.map((t) => (
                <li key={t.id} className="list-none">
                  <ul className="m-0 list-none p-0">{node(t)}</ul>
                  <ReviewActions t={t} onChanged={reload} />
                </li>
              ))}
            </ul>
          </section>
        )}
        {dated.map(({ group, tasks: ts }) => (
          <GroupHead key={group} g={group} n={ts.length} list={<ul className="m-0 list-none p-0">{ts.map(node)}</ul>} />
        ))}
      </div>
      {/* 4. いつも下に出る、すぐ追加の欄 */}
      <Composer projects={[...new Set([...allProjects, ...projectNames])]} project={addProject} setProject={setAddProject} due={addDue} setDue={setAddDue} value={adding} onChange={setAdding} onAdd={() => void add()} inputRef={addRef} />
    </div>
  );

  return (
    <div className="h-full">
      <div className="mx-auto flex h-full w-full max-w-[520px] flex-col md:max-w-none 2xl:max-w-[1760px]">
        <div className="flex min-h-0 flex-1">
          {listPane}
          {id ? (
            <TaskDetail key={id} id={id} snap={snap} onChanged={reload} onBack={() => (location.hash = listHref(hashParams(), null))} />
          ) : (
            <div className="hidden flex-1 items-center justify-center text-sm text-mute lg:flex">タスクを選ぶと、ここに中身が出ます</div>
          )}
        </div>
      </div>
    </div>
  );
}

export { IconButton };
