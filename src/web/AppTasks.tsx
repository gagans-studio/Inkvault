// タスク（TASK-173 段階2）: 一覧（状態・プロジェクト・語で絞る、すぐ追加、チェックで完了）と、1件の中身。
// 広い画面では一覧と中身を左右に並べる。見回りが登録したもの（メール・Beeper・ops）も、画面で足したものも同じ一覧。
import { IconButton } from "./sheet";
import { ing } from "./dots";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AppTask, AppTaskList, AppTaskStatus, Snapshot } from "../shared/types";
import { FolderIcon, json } from "./memo-light";
import { PageHead } from "./pagehead";
import { AddField } from "./AddField";
import { createTask, fetchTaskList, patchTask, taskSync, TaskSyncBadge } from "./task-db";
import { Icon } from "./ui";
import { Glyph } from "./sheet";
import { PopButton, ProjectPanel, ROW, TagPanel } from "./facet-ui";
import { MAX_FACET_VALUES, type TagMode } from "../shared/memo-filter";
import { isTaskSort, TASK_SORTS, type TaskSort } from "../shared/task-sort";
import { BUCKETS, BUCKET_CLS, STATUS_LABEL, UNDONE_LABEL, OPEN, STATUS_DOT, dueBucket, topLevel, TaskNode } from "./TaskRow";
import { TaskDetail } from "./TaskDetail";
import { Skeleton } from "./loading";
import { DEFAULT_STALE_RULE, STALE_STATUSES, staleDays } from "../shared/stale";

function hashParams(): URLSearchParams {
  return new URLSearchParams(location.hash.split("?")[1] ?? "");
}

function listHref(p: URLSearchParams, id?: number | null) {
  const s = p.toString();
  return `${id ? `#/todo/${id}` : "#/todos"}${s ? `?${s}` : ""}`;
}

/** 並び替え。何も選ばないときは、状態ごとに区切って中は期日順 */
const SORT_OPTIONS: { id: TaskSort | null; label: string }[] = [
  { id: null, label: "状態ごと（期日順）" },
  { id: "due", label: "期日で区切る" },
  ...TASK_SORTS.filter((x) => x.id !== "due"),
];

type Scope = "open" | "inbox" | "todo" | "doing" | "done";

/** Undone の中の状態。一覧の絞り込みでは Undone の枠の中に並べて、関係が見えるようにする */
const UNDONE_SCOPES = OPEN as ("inbox" | "todo" | "doing")[];

function ChipToggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button aria-pressed={on} onClick={onClick} className={`flex h-9 flex-none items-center whitespace-nowrap rounded-lg border px-2.5 text-[12px] ${on ? "border-ink font-semibold text-ink" : "border-line text-mute"}`}>
      {children}
    </button>
  );
}

function ScopeTab({ label, n, on, onPick }: { label: string; n: number; on: boolean; onPick: () => void }) {
  return (
    <button role="tab" aria-selected={on} onClick={onPick} className={`flex flex-none items-center gap-1 whitespace-nowrap rounded-pill px-1.5 py-1.5 text-[12px] min-[390px]:px-2 ${on ? "bg-ink font-semibold text-paper" : "text-ink-2 hover:bg-chip"}`}>
      {label}
      {n > 0 && <span className={`text-[10.5px] tabular-nums ${on ? "opacity-70 max-[359px]:hidden" : "text-mute max-[412px]:hidden"}`}>{n}</span>}
    </button>
  );
}

export function TasksScreen({ snap, id }: { snap: Snapshot | null; id: number | null }) {
  const params = hashParams();
  const raw = params.get("s");
  const scope: Scope = raw === "inbox" || raw === "todo" || raw === "doing" || raw === "done" ? raw : "open";
  // プロジェクト・タグは複数選べる（アドレスには同じ名前で並べる）。プロジェクトは「どれか」、タグは すべて含む／どれか
  const projects = params.getAll("project");
  const tags = params.getAll("tag");
  const tagMode: TagMode = params.get("mode") === "or" ? "or" : "and";
  const facetKey = JSON.stringify([projects, tags, tagMode]);
  const showApprovals = params.get("approvals") === "1";
  const sortParam = params.get("sort");
  const sort: TaskSort | null = isTaskSort(sortParam) ? sortParam : null;
  /** 期日で区切る（見出しを 今日・今週… にする）のは sort=due のときだけ。何も選ばないときは状態ごとに区切り、中は期日順 */
  const byDue = sort === "due";
  // 滞留だけ（開いているもののうち、状態ごとのしきい値の日数より前から動いていないもの）。Undone・Inbox・Todo・AI-Driven と組み合わせる
  const onlyStale = params.get("stale") === "1" && scope !== "done";
  const [q, setQ] = useState("");
  const [list, setList] = useState<AppTaskList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  const addRef = useRef<HTMLInputElement>(null);
  const [bump, setBump] = useState(0);
  const reload = useCallback(() => setBump((x) => x + 1), []);

  useEffect(() => {
    const p = new URLSearchParams();
    p.set("status", scope === "open" ? OPEN.join(",") : scope);
    if (onlyStale) p.set("stale", "1");
    for (const x of projects) p.append("projects", x);
    for (const x of tags) p.append("tags", x);
    if (tags.length > 1 && tagMode === "or") p.set("tagMode", "or");
    if (sort) p.set("sort", sort);
    if (showApprovals) p.set("approvals", "1");
    if (q.trim()) p.set("q", q.trim());
    const t = setTimeout(
      () =>
        fetchTaskList(p)
          .then((l) => {
            setList(l);
            setError(null);
          })
          .catch((e) => setError(String(e instanceof Error ? e.message : e))),
      q ? 200 : 0,
    );
    return () => clearTimeout(t);
  }, [scope, facetKey, sort, q, bump, snap, showApprovals, onlyStale]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => taskSync.onEvent((e) => e.type === "synced" && reload()), [reload]);

  const go = (k: string, v: string | null, keepId = true) => {
    const p = hashParams();
    if (v === null) p.delete(k);
    else p.set(k, v);
    location.hash = listHref(p, keepId ? id : null);
  };

  /** プロジェクト・タグは押すたびに足す・外す */
  const toggleIn = (key: "project" | "tag", value: string) => {
    const p = hashParams();
    const cur = p.getAll(key);
    const next = cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value].slice(0, MAX_FACET_VALUES);
    p.delete(key);
    for (const x of next) p.append(key, x);
    location.hash = listHref(p, id);
  };
  const setTagMode = (m: TagMode) => go("mode", m === "or" ? "or" : null);
  const clearFacets = () => {
    const p = hashParams();
    for (const k of ["project", "tag", "mode", "stale", "approvals"]) p.delete(k);
    location.hash = listHref(p, id);
  };
  const [facetTab, setFacetTab] = useState<"basic" | "project" | "tag">("basic");

  const toggle = async (t: AppTask) => {
    const done = t.status === "done";
    await patchTask(t.id, { status: done ? "todo" : "done" }).catch((e) => setError(String(e instanceof Error ? e.message : e)));
    reload();
  };

  const add = async () => {
    const title = adding.trim();
    if (!title) return;
    try {
      const t = await createTask({ title, project: projects.length === 1 && projects[0] ? projects[0] : null, tags: tags.length === 1 ? tags : undefined });
      setAdding("");
      reload();
      // 広い画面では足したものを右に開く
      if (matchMedia("(min-width: 1024px)").matches) location.hash = listHref(hashParams(), t.id);
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    }
  };

  // 期限順なら期限で区切る。そうでなければ Undone は状態ごとに区切る（Inbox → Todo → AI-Driven）
  const staleRule = list?.stale?.rule ?? DEFAULT_STALE_RULE;
  // 滞留のときは、端末の写し（オフライン・送っていない変更）から来たものもここで同じ基準に揃える
  const all = onlyStale ? (list?.tasks ?? []).filter((t) => staleDays(t, staleRule) !== null).sort((a, b) => a.updatedAt - b.updatedAt) : (list?.tasks ?? []);
  // 札の件数は今の状態の絞り込みに合わせる（Undone なら3つの合計）
  const staleTotal = STALE_STATUSES.filter((s) => scope === "open" || scope === s).reduce((a, s) => a + (list?.stale?.counts[s] ?? 0), 0);
  const groups: { key: string; label?: string; cls?: string; dot?: string; tasks: AppTask[] }[] = onlyStale
    ? STALE_STATUSES.filter((s) => staleRule[s] > 0).map((s) => ({ key: s, label: `${STATUS_LABEL[s]} · ${staleRule[s]}日以上動きなし`, cls: "text-orange-ink", dot: STATUS_DOT[s], tasks: all.filter((t) => t.status === s) })).filter((g) => g.tasks.length)
    : byDue
    ? BUCKETS.map((b) => ({ key: b, label: b, cls: BUCKET_CLS[b], tasks: all.filter((t) => dueBucket(t.due) === b) })).filter((g) => g.tasks.length)
    : scope === "open"
      ? (["inbox", "todo", "doing"] as AppTaskStatus[]).map((s) => ({ key: s, label: STATUS_LABEL[s], dot: STATUS_DOT[s], tasks: all.filter((t) => t.status === s) })).filter((g) => g.tasks.length)
      : [{ key: scope, tasks: all }];
  const lp = hashParams();
  const nFilter = projects.length + tags.length + Number(onlyStale) + Number(showApprovals);
  const heading = [...(projects.length ? [projects.map((p) => p || "未仕訳").join("・")] : []), ...(tags.length ? [tags.map((t) => `#${t}`).join(tagMode === "or" && tags.length > 1 ? " または " : " ")] : [])].join(" / ");

  const listPane = (
    <div className={`flex min-h-0 min-w-0 flex-col ${id ? "hidden lg:flex" : "flex"} lg:w-[440px] lg:flex-none lg:border-r lg:border-line 2xl:w-[520px]`}>
      <PageHead title="タスク" onPlus={() => addRef.current?.focus()} plusLabel="タスクを追加" settings />
      <div className="flex justify-end px-4 empty:hidden"><TaskSyncBadge /></div>
      {heading && <div className="truncate px-5 pb-1 text-[12.5px] font-semibold text-ink-2">{heading}</div>}
      <div className="flex flex-col gap-2 px-4 pb-2">
        <AddField
          inputRef={addRef}
          value={adding}
          onChange={setAdding}
          onAdd={() => void add()}
          placeholder={projects.length === 1 && projects[0] ? `${projects[0]} にタスクを追加` : "タスクを追加"}
          className="relative flex h-10 items-center gap-2 rounded-lg border border-line-2 bg-panel px-3"
          inputClassName="w-full min-w-0 flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-mute"
        />
        <div className="flex items-center gap-2">
          <label className="relative flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg bg-chip px-3 text-mute">
            <Icon name="search" size={15} />
            <span className="sr-only">タスクを探す</span>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="探す" className="w-full min-w-0 flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-mute" />
          </label>
          <PopButton icon="sort" label="並び替え" active={sort !== null}>
            {(close) =>
              SORT_OPTIONS.map((o) => (
                <button key={o.id ?? "state"} role="menuitemradio" aria-checked={sort === o.id} onClick={() => (go("sort", o.id, false), close())} className={ROW}>
                  <span className="flex-1">{o.label}</span>
                  {sort === o.id && <Glyph name="check" size={16} />}
                </button>
              ))
            }
          </PopButton>
          <PopButton icon="filter" label="絞り込み" active={nFilter > 0} dot={nFilter > 0} wide>
            {() => {
              // 項目が多いので、最初に分類（基本・プロジェクト・タグ）を選び、その分類の中身だけを出す
              const tabs = [
                { id: "basic" as const, label: "基本", n: Number(onlyStale) + Number(showApprovals) },
                ...(list && (list.projects.length > 0 || projects.length > 0) ? [{ id: "project" as const, label: "プロジェクト", n: projects.length }] : []),
                ...(list && ((list.tags ?? []).length > 0 || tags.length > 0) ? [{ id: "tag" as const, label: "タグ", n: tags.length }] : []),
              ];
              const cur = tabs.some((x) => x.id === facetTab) ? facetTab : "basic";
              return (
                <>
                  <div role="tablist" aria-label="絞り込みの分類" className="flex flex-wrap gap-1 px-2.5 pb-1.5 pt-1">
                    {tabs.map((x) => (
                      <button key={x.id} role="tab" aria-selected={cur === x.id} onClick={() => setFacetTab(x.id)} className={`flex min-h-7 items-center gap-1 rounded-pill px-2.5 text-[12px] ${cur === x.id ? "bg-ink font-semibold text-paper" : "text-ink-2 hover:bg-chip"}`}>
                        {x.label}
                        {x.n > 0 && <span className={`rounded-full px-1.5 text-[10.5px] font-semibold tabular-nums ${cur === x.id ? "bg-paper/25" : "bg-ink text-paper"}`}>{x.n}</span>}
                      </button>
                    ))}
                  </div>
                  <div role="tabpanel" className="border-t border-line pt-1">
                    {cur === "basic" && (
                      <>
                        {scope !== "done" && (
                          <button role="menuitemcheckbox" aria-checked={onlyStale} onClick={() => go("stale", onlyStale ? null : "1", false)} className={ROW}>
                            <Icon name="hourglass" size={16} />
                            <span className="flex-1">滞留だけ</span>
                            {staleTotal > 0 && <span className="text-[11px] tabular-nums text-orange-ink">{staleTotal}</span>}
                            <span className="w-4 flex-none">{onlyStale && <Glyph name="check" size={16} />}</span>
                          </button>
                        )}
                        {scope === "done" && (
                          <button role="menuitemcheckbox" aria-checked={showApprovals} onClick={() => go("approvals", showApprovals ? null : "1", false)} className={ROW}>
                            <Glyph name="archive" size={16} />
                            <span className="flex-1">承認も表示</span>
                            <span className="w-4 flex-none">{showApprovals && <Glyph name="check" size={16} />}</span>
                          </button>
                        )}
                      </>
                    )}
                    {cur === "project" && list && <ProjectPanel list={list} projects={projects} toggle={(p) => toggleIn("project", p)} />}
                    {cur === "tag" && list && <TagPanel list={{ tags: list.tags ?? [] }} tags={tags} mode={tagMode} toggle={(t) => toggleIn("tag", t)} setMode={setTagMode} />}
                  </div>
                  {nFilter > 0 && (
                    <button role="menuitem" onClick={clearFacets} className={`${ROW} border-t border-line text-mute`}>
                      <Glyph name="close" size={16} />
                      絞り込みをすべて外す
                    </button>
                  )}
                </>
              );
            }}
          </PopButton>
          <IconButton name="calendar" label="タスクカレンダー" href="#/calendar" tone="chip" size={16} className="!size-9" />
        </div>
      </div>
      {/* 必ず1行。横にスクロールさせない。幅が足りないときは件数を落とす */}
      <div className="flex max-w-[440px] items-center gap-1 px-4 pb-1" role="tablist" aria-label="状態">
        {/* Undone は枠。枠の頭を押すと全部、中の状態を押すとそれだけ */}
        <div className={`flex min-w-0 flex-1 items-center justify-between rounded-pill border p-0.5 ${scope === "done" ? "border-line" : "border-line-2"}`}>
          <ScopeTab label={UNDONE_LABEL} n={OPEN.reduce((a, k) => a + (list?.counts[k] ?? 0), 0)} on={scope === "open"} onPick={() => go("s", null, false)} />
          <span className="h-4 w-px flex-none bg-line" aria-hidden="true" />
          {UNDONE_SCOPES.map((s) => (
            <ScopeTab key={s} label={STATUS_LABEL[s]} n={list?.counts[s] ?? 0} on={scope === s} onPick={() => go("s", s, false)} />
          ))}
        </div>
        <ScopeTab label={STATUS_LABEL.done} n={0} on={scope === "done"} onPick={() => go("s", "done", false)} />
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-6">
        {error && <div className="mx-4 mt-2 rounded-lg bg-orange-soft px-3 py-2 text-xs text-orange-ink" role="alert">{error}</div>}
        {!list && !error && <Skeleton />}
        {onlyStale && list && (
          <div className="mx-4 mt-2 rounded-lg bg-chip/60 px-3 py-1.5 text-[11.5px] text-mute">
            最後に動いてから {STALE_STATUSES.filter((s) => staleRule[s] > 0).map((s) => `${STATUS_LABEL[s]} ${staleRule[s]}日`).join("・") || "（しきい値なし）"} を過ぎたもの。長く動いていない順
          </div>
        )}
        {list && all.length === 0 && <div className="px-6 pt-12 text-center text-sm text-mute">{onlyStale ? "滞留しているタスクはありません" : q || projects.length || tags.length ? "当てはまるタスクはありません" : `${scope === "open" ? UNDONE_LABEL : STATUS_LABEL[scope]} のタスクはありません`}</div>}
        {groups.map((g) => (
          <section key={g.key} className="pt-3">
            {g.label && (
              <div className={`flex items-center gap-1.5 px-5 pb-1 text-[11px] font-semibold tracking-wide ${g.cls ?? "pl-label"}`}>
                {g.dot && <span className="size-2 rounded-full" style={{ background: g.dot }} />}
                {g.label}<span className="tabular-nums">{g.tasks.length}</span>
              </div>
            )}
            <ul className="m-0 list-none p-0">
              {/* 探しているときは、当たったサブタスクを親に隠さない */}
              {(q.trim() ? g.tasks : topLevel(g.tasks, list?.tasks)).map((t) => (
                <TaskNode key={t.id} t={t} selectedId={id} href={(x) => listHref(lp, x.id)} onToggle={toggle} onChanged={reload} snap={snap} staleRule={staleRule} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );

  return (
    <div className={`h-full`}>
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
