// メモ（TASK-174）。Obsidian に寄せた見た目: 一覧は静かな行の並び（広い画面では左にプロジェクトとタグ）、
// 1件は開いたらそのまま書ける（ライブプレビュー・自動保存）。題は大きく、プロジェクトとタグはプロパティ欄に。
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { memoRef } from "../shared/memo-ref";
import type { MemoList, MemoSummary } from "../shared/types";
import { PageHead } from "./pagehead";
import { Icon, Nav, RAIL, ago } from "./ui";
import { E2eeIcon, SecretBadges } from "./memo-badge";
import { FolderIcon, json, ProjectGlyph, TagIcon, useProjectEmojis } from "./memo-light";
import { type TagNode, tagTree } from "./tag-tree";
import { AmoebaLoader, Skeleton } from "./loading";
import { Glyph, useConfirm } from "./sheet";
import { DEFAULT_SORT, filterCount, filterMemos, isMemoSort, type MemoFilter, type MemoSort, NO_FILTER, SORTS, sortMemos } from "./memo-order";
import { MemoLink } from "./pjmenus";
import { localMemoList, memoList, memoSync, SyncBadge, useMemoSyncStatus } from "./memo-db";
import { CopyRef } from "./touch";
import { Author } from "./author";
import { BusyVeil } from "./dots";
import { SetupSheet, Sheet, UnlockPanel, secretWarning } from "./SecretMemo";
import * as vault from "./memo-vault";
import { bulkEncrypt } from "./memo-bulk";
import { toast } from "./touch";
import { MAX_FACET_VALUES, type TagMode } from "../shared/memo-filter";

/** #/memos?project=..&tag=..&archived=1 の絞り込み */
export function hashQuery(): URLSearchParams {
  return new URLSearchParams(location.hash.split("?")[1] ?? "");
}

export function listHref(q: URLSearchParams) {
  const s = q.toString();
  return s ? `#/memos?${s}` : "#/memos";
}

/** 更新日で区切る見出し */
function bucket(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const day = 86_400_000;
  if (ms >= today.getTime()) return "今日";
  if (ms >= today.getTime() - day) return "昨日";
  if (ms >= today.getTime() - 6 * day) return "この1週間";
  if (d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth()) return "今月";
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
}

/** まとめて E2EE 化できるメモ（まだ暗号化していない・アーカイブしていない） */
const canPick = (m: MemoSummary) => !m.secret && !m.archived;

/** メモの1行。子があれば右に数を出し、押すと下に開く。選ぶモードでは、押すと選ぶ（開かない） */
function MemoNode({ m, kids, onChanged, depth = 0, currentId, pick }: { m: MemoSummary; kids: Map<number, MemoSummary[]>; onChanged: () => void; depth?: number; currentId: number | null; pick?: { picked: Set<number>; toggle: (id: number) => void } }) {
  const [open, setOpen] = useState(false);
  const emojis = useProjectEmojis();
  const children = kids.get(m.id) ?? [];
  return (
    <>
      <div className="flex items-start" style={depth ? { paddingLeft: Math.min(depth, 4) * 16 } : undefined}>
        {pick ? (
          <button
            type="button"
            role="checkbox"
            aria-checked={pick.picked.has(m.id)}
            aria-disabled={!canPick(m)}
            onClick={() => canPick(m) && pick.toggle(m.id)}
            className={`mx-2 flex min-w-0 flex-1 items-start gap-3 rounded-lg px-3 py-2.5 text-left text-ink hover:bg-chip/70 ${pick.picked.has(m.id) ? "bg-chip" : ""} ${canPick(m) ? "" : "opacity-50"}`}
          >
            <span aria-hidden="true" className={`mt-0.5 flex size-[18px] flex-none items-center justify-center rounded-md border ${pick.picked.has(m.id) ? "border-ink bg-ink text-paper" : "border-line-2 bg-panel"}`}>
              {pick.picked.has(m.id) && <Glyph name="check" size={13} />}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex items-baseline gap-3">
                <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{m.secret && <><SecretBadges size={13} /> </>}{m.title}</span>
                <span className="flex-none text-[11px] tabular-nums text-mute">{m.secret ? "暗号化ずみ" : ago(m.updatedAt)}</span>
              </span>
              {m.excerpt && m.excerpt !== m.title && <span className="line-clamp-1 text-[12px] leading-relaxed text-mute">{m.excerpt}</span>}
            </span>
          </button>
        ) : (
          <MemoLink m={m} onChanged={onChanged} current={m.id === currentId} className={`mx-2 flex min-w-0 flex-1 flex-col gap-0.5 rounded-lg px-3 py-2.5 text-ink no-underline hover:bg-chip/70 active:bg-chip ${m.id === currentId ? "bg-chip" : ""}`}>
            <span className="flex items-baseline gap-3">
              <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{m.secret && <><SecretBadges size={13} /> </>}{m.title}</span>
              {memoRef(m.id) && <CopyRef text={memoRef(m.id)!} className="flex-none font-mono text-[10.5px] text-mute" />}
              <span className="flex flex-none items-center gap-1.5 text-[11px] tabular-nums text-mute">{m.author && <Author a={m.author} size={16} />}{ago(m.updatedAt)}</span>
            </span>
            {m.excerpt && m.excerpt !== m.title && <span className="line-clamp-2 text-[12px] leading-relaxed text-mute">{m.excerpt}</span>}
            {(m.project || m.tags.length > 0) && (
              <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 pt-0.5 text-[11.5px] text-mute">
                {m.project && (
                  <span className="flex items-center gap-1"><ProjectGlyph emoji={emojis[m.project]} size={12} />{m.project}</span>
                )}
                {m.tags.map((t) => <span key={t} className="rounded-md bg-chip px-1.5 py-px text-[11px] text-ink-2"><span className="text-mute">#</span>{t}</span>)}
              </span>
            )}
          </MemoLink>
        )}
        {children.length > 0 && (
          <button onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`子のメモ ${children.length} 件を${open ? "たたむ" : "開く"}`} className="mr-2 mt-1 flex min-h-10 min-w-10 flex-none items-center justify-center gap-0.5 rounded-lg text-[12px] font-semibold tabular-nums text-ink-2 hover:bg-chip">
            {children.length}<span aria-hidden="true">{open ? "▴" : "▾"}</span>
          </button>
        )}
      </div>
      {open && children.map((c) => <MemoNode key={c.id} m={c} kids={kids} onChanged={onChanged} depth={depth + 1} currentId={currentId} pick={pick} />)}
    </>
  );
}

/** ピン留めを先頭にして並べ、更新順のときは日付で区切る。作成順・題名順は区切らず1つの見出しにする */
function groupMemos(memos: MemoSummary[], sort: MemoSort): [string, MemoSummary[]][] {
  const sorted = sortMemos(memos, sort);
  const ordered = [...sorted.filter((m) => m.pinned), ...sorted.filter((m) => !m.pinned)];
  if (sort.startsWith("updated")) return groupByDate(ordered);
  const label = SORTS.find((s) => s.id === sort)?.label ?? "";
  const pinned = ordered.filter((m) => m.pinned);
  const rest = ordered.filter((m) => !m.pinned);
  return [...(pinned.length ? [["ピン留め", pinned] as [string, MemoSummary[]]] : []), ...(rest.length ? [[label, rest] as [string, MemoSummary[]]] : [])];
}

function groupByDate(memos: MemoSummary[]): [string, MemoSummary[]][] {
  const out: [string, MemoSummary[]][] = [];
  for (const m of memos) {
    const b = m.pinned ? "ピン留め" : bucket(m.updatedAt);
    if (out.length && out[out.length - 1][0] === b) out[out.length - 1][1].push(m);
    else out.push([b, [m]]);
  }
  return out;
}

const Chevron = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
);

/** 絞り込みメニューの中の「プロジェクト」。「/」で束ねた木。束を選ぶと、その下のプロジェクトも入る（どれか） */
function ProjectPanel({ list, projects, toggle }: { list: MemoList; projects: string[]; toggle: (p: string) => void }) {
  const emojis = useProjectEmojis();
  const counts = new Map(list.projects.map((p) => [p.name, p.count]));
  const names = [...list.projects.map((p) => p.name), ...projects.filter((p) => p && !counts.has(p))];
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const flip = (path: string) =>
    setClosed((c) => {
      const n = new Set(c);
      if (n.has(path)) n.delete(path);
      else n.add(path);
      return n;
    });
  /** 束（またはその下）の件数。束の名前そのものが付いたメモも含む */
  const under = (n: TagNode): number => (counts.get(n.path) ?? 0) + n.children.reduce((s, c) => s + under(c), 0);
  const walk = (n: TagNode, depth: number): ReactNode => {
    const on = projects.includes(n.path);
    const folder = n.children.length > 0;
    const open = !closed.has(n.path);
    return (
      <div key={n.path}>
        <div className="flex items-center" style={{ paddingLeft: depth * 14 }}>
          <button role="menuitemcheckbox" aria-checked={on} onClick={() => toggle(n.path)} className={`${ROW} min-w-0 flex-1`}>
            {folder ? <FolderIcon size={14} /> : <ProjectGlyph emoji={emojis[n.path]} />}
            <span className="min-w-0 flex-1 truncate" title={n.path}>{n.label}</span>
            <span className="flex-none text-[11px] tabular-nums text-mute">{under(n)}</span>
            <span className="w-4 flex-none">{on && <Glyph name="check" size={16} />}</span>
          </button>
          {folder && (
            <button type="button" onClick={() => flip(n.path)} aria-expanded={open} aria-label={`束 ${n.path} を${open ? "閉じる" : "開く"}`} className="mr-1 flex size-8 flex-none items-center justify-center rounded-lg text-mute hover:bg-chip">
              <span className={`transition-transform ${open ? "rotate-90" : ""}`}><Chevron /></span>
            </button>
          )}
        </div>
        {folder && open && n.children.map((c) => walk(c, depth + 1))}
      </div>
    );
  };
  return (
    <div role="group" aria-label="プロジェクト">
      <div className="px-4 pb-1 pt-1 text-[11px] text-mute">どれか。束を選ぶと、中のプロジェクトも入る</div>
      {tagTree(names).map((n) => walk(n, 0))}
      <button role="menuitemcheckbox" aria-checked={projects.includes("")} onClick={() => toggle("")} className={ROW}>
        <span className="w-[14px] flex-none" />
        <span className="flex-1">未仕訳</span>
        <span className="w-4 flex-none">{projects.includes("") && <Glyph name="check" size={16} />}</span>
      </button>
    </div>
  );
}

/** 絞り込みメニューの中の「タグ」。「すべて含む（AND）」と「どれか（OR）」を切り替える */
function TagPanel({ list, tags, mode, toggle, setMode }: { list: MemoList; tags: string[]; mode: TagMode; toggle: (t: string) => void; setMode: (m: TagMode) => void }) {
  const maxCount = Math.max(1, ...list.tags.map((t) => t.count));
  const weight = (n: number) => Math.max(0, Math.min(1, maxCount <= 1 ? 0.5 : Math.log(n) / Math.log(maxCount)));
  // タグ: 白地に細い線の静かなチップ。よく使うタグほど少し大きく・濃く（件数の対数で w は 0〜1）
  const tagChip = (on: boolean, w = 0) =>
    `inline-flex max-w-full items-center gap-1 rounded-lg border px-2 py-[3px] text-left leading-tight transition-colors ${
      on ? "border-ink bg-ink font-semibold text-paper" : `border-line bg-panel hover:border-line-2 hover:text-ink ${w > 0.6 ? "font-medium text-ink" : "text-ink-2"}`
    }`;
  const names = [...list.tags.map((t) => t.name), ...tags.filter((t) => !list.tags.some((x) => x.name === t))];
  return (
    <div role="group" aria-label="タグ" className="pb-2">
      <div className="flex items-center gap-1.5 px-4 pb-1 pt-1 text-[11px] text-mute">
        <TagIcon size={12} />
        <span className="flex-1">{mode === "or" ? "どれかを含む" : "すべてを含む"}</span>
        <span className="flex overflow-hidden rounded-md border border-line" role="radiogroup" aria-label="タグの組み合わせ">
          {([["and", "すべて含む"], ["or", "どれか"]] as const).map(([v, label]) => (
            <button key={v} role="radio" aria-checked={mode === v} onClick={() => setMode(v)} className={`px-2 py-0.5 text-[11px] font-semibold ${mode === v ? "bg-ink text-paper" : "bg-panel text-ink-2 hover:bg-chip"}`}>
              {label}
            </button>
          ))}
        </span>
      </div>
      {names.length === 0 && <div className="px-4 py-3 text-[12.5px] text-mute">タグはまだありません</div>}
      <div className="flex flex-wrap items-center gap-1.5 px-4 pt-1">
        {names.map((name) => {
          const on = tags.includes(name);
          const n = list.tags.find((t) => t.name === name)?.count;
          const w = n === undefined ? 0 : weight(n);
          return (
            <button key={name} role="menuitemcheckbox" aria-checked={on} title={n === undefined ? name : `${name}（${n}）`} className={tagChip(on, w)} style={{ fontSize: 12 + Math.round(w * 3) / 2 }} onClick={() => toggle(name)}>
              <span aria-hidden="true" className={`flex-none ${on ? "opacity-60" : "text-mute"}`}>#</span>
              <span className="min-w-0 truncate">{name}</span>
              {n !== undefined && <span className={`flex-none pl-0.5 text-[10px] font-normal tabular-nums ${on ? "opacity-60" : "text-mute"}`}>{n}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const SORT_KEY = "gh-memo-sort";

function readSort(): MemoSort {
  try {
    const v = localStorage.getItem(SORT_KEY);
    if (isMemoSort(v)) return v;
  } catch {
    /* 覚えられない端末は既定の並び */
  }
  return DEFAULT_SORT;
}

/** 検索の右のアイコン。押すと下に小さなメニューが開く（外を押すと閉じる） */
function PopButton({ icon, label, active, dot, wide, children }: { icon: "sort" | "filter"; label: string; active: boolean; dot?: boolean; wide?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative flex-none">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        className={`relative flex h-9 w-9 items-center justify-center rounded-lg ${active ? "bg-ink text-paper" : "bg-chip text-mute"}`}
      >
        <Glyph name={icon} size={17} />
        {dot && <span aria-hidden="true" className="absolute right-1 top-1 size-2 rounded-full bg-approve ring-1 ring-ink/30" />}
      </button>
      {open && (
        <>
          <button className="fixed inset-0 z-10 cursor-default" aria-label="閉じる" onClick={() => setOpen(false)} />
          <div className={`absolute right-0 top-10 z-20 max-h-[min(70vh,560px)] overflow-y-auto overflow-x-hidden rounded-xl border border-line bg-panel py-1 shadow-xl ${wide ? "w-[300px] max-w-[calc(100vw-24px)]" : "w-56"}`} role="menu" aria-label={label}>
            {children(() => setOpen(false))}
          </div>
        </>
      )}
    </div>
  );
}

const ROW = "flex w-full items-center gap-2 px-4 py-2.5 text-left text-[13.5px] hover:bg-chip";

const MemoPage = lazy(() => import("./MemoPage").then((m) => ({ default: m.MemoPage })));

/**
 * メモの画面。広い画面（lg 以上）は左に一覧、右にメモの中を同時に出す。
 * 狭い画面は、メモを開いているあいだだけ中を全画面で出す（一覧は裏に残す）。
 * 一覧と中は同じ部品の中にあるので、メモを切り替えても一覧は作り直さない（並び・絞り込み・スクロールが残る）
 */
export function MemoListPage({ open }: { open?: number | "new" }) {
  const sync = useMemoSyncStatus();
  // 絞り込み（プロジェクト・タグ・アーカイブ）。メモを開いている間は、アドレスを変えずにここで持つ（変えるとメモが閉じてしまう）
  const [params, setParams] = useState(() => (open === undefined ? hashQuery() : new URLSearchParams()));
  useEffect(() => {
    const on = () => location.hash.startsWith("#/memos") && setParams(hashQuery());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const projects = params.getAll("project");
  const tags = params.getAll("tag");
  const tagMode: TagMode = params.get("mode") === "or" ? "or" : "and";
  const archived = params.get("archived") === "1";
  const facetKey = params.toString();
  const [q, setQ] = useState("");
  const [list, setList] = useState<MemoList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bump, setBump] = useState(0);
  // いま開いているメモ。アドレスの変化に自分で追従する（新しいメモは最初の保存でアドレスだけ書き換わり、hashchange が起きないため、App の持つアドレスは古いままになる）
  const [route, setRoute] = useState<number | "new" | undefined>(open);
  const routeRef = useRef(route);
  const [editorKey, setEditorKey] = useState(0);
  useEffect(() => {
    const on = () => {
      const m = location.hash.match(/^#\/memo\/(new|-?[0-9]{1,18})(?:\?|$)/);
      const next = m ? (m[1] === "new" ? "new" : Number(m[1])) : location.hash.startsWith("#/memos") ? undefined : routeRef.current;
      if (next === routeRef.current) return;
      routeRef.current = next;
      setRoute(next);
      setEditorKey((k) => k + 1); // 別のメモ（や新しいメモ）は、エディタを作り直す
    };
    // 新しいメモの最初の保存で番号が付いた。エディタは作り直さず、一覧の選択だけ合わせて一覧を取り直す
    const saved = (e: Event) => {
      const id = Number((e as CustomEvent).detail) || null;
      if (id !== null && routeRef.current !== undefined) {
        routeRef.current = id;
        setRoute(id);
      }
      setBump((x) => x + 1);
    };
    addEventListener("hashchange", on);
    addEventListener("memo-saved", saved);
    return () => {
      removeEventListener("hashchange", on);
      removeEventListener("memo-saved", saved);
    };
  }, []);
  const currentId = typeof route === "number" ? route : null;
  const [sort, setSortState] = useState<MemoSort>(readSort);
  const [filter, setFilter] = useState<MemoFilter>(NO_FILTER);
  const setSort = (v: MemoSort) => {
    setSortState(v);
    try {
      localStorage.setItem(SORT_KEY, v);
    } catch {
      /* この回だけ */
    }
  };

  useEffect(() => {
    const p = new URLSearchParams();
    if (q.trim()) p.set("q", q.trim());
    for (const x of projects) p.append("projects", x);
    for (const x of tags) p.append("tags", x);
    if (tags.length > 1 && tagMode === "or") p.set("tagMode", "or");
    if (archived) p.set("archived", "1");
    const t = setTimeout(
      () => {
        // 端末の写しをすぐ出して、サーバーの一覧で置き換える。語を探すときは本文を読むので、先出しはしない（つながらなければ memoList が端末で探す）
        if (!q.trim()) void localMemoList(p).then((l) => l.memos.length && setList((cur) => cur ?? l)).catch(() => {});
        memoList(p)
          .then((l) => {
            setList(l);
            setError(null);
          })
          .catch((e) => setError(String(e instanceof Error ? e.message : e)));
      },
      q ? 200 : 0,
    );
    return () => clearTimeout(t);
  }, [q, facetKey, sync.pending, bump]);

  const commit = (p: URLSearchParams) => {
    setParams(p);
    if (route === undefined) history.replaceState(null, "", listHref(p));
  };
  /** プロジェクト・タグは複数選べる。押すたびに足す・外す（アドレスには同じ名前で並べる） */
  const toggleIn = (key: "project" | "tag", value: string) => {
    const cur = params.getAll(key);
    const next = cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value].slice(0, MAX_FACET_VALUES);
    const p = new URLSearchParams(params);
    p.delete(key);
    for (const x of next) p.append(key, x);
    commit(p);
  };
  const setTagMode = (m: TagMode) => {
    const p = new URLSearchParams(params);
    if (m === "or") p.set("mode", "or");
    else p.delete("mode");
    commit(p);
  };
  const toggleArchived = () => {
    const p = new URLSearchParams(params);
    if (archived) p.delete("archived");
    else p.set("archived", "1");
    commit(p);
  };
  const clearFilter = () => {
    setFilter(NO_FILTER);
    commit(new URLSearchParams(archived ? { archived: "1" } : {}));
  };

  // 新規は、いま絞っているプロジェクト・タグを最初から付けておく（1つだけ選んでいるとき）
  const newHref = (() => {
    const p = new URLSearchParams();
    if (projects.length === 1 && projects[0]) p.set("project", projects[0]);
    if (tags.length === 1) p.set("tag", tags[0]);
    const s = p.toString();
    return s ? `#/memo/new?${s}` : "#/memo/new";
  })();

  // ── まとめて E2EE 化（選ぶモード） ──
  const { ask, node: confirmNode } = useConfirm();
  const [facetTab, setFacetTab] = useState<"basic" | "project" | "tag" | "author">("basic");
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [sheet, setSheet] = useState<null | "setup" | "unlock">(null);
  const leaveSelect = () => {
    setSelecting(false);
    setPicked(new Set());
  };
  const startSelect = () => {
    if (selecting) return leaveSelect();
    setSelecting(true);
    // 開いているメモは閉じる（暗号化の途中で、開いたエディタの保存とぶつからないように）。絞り込みはアドレスに移して残す
    if (route !== undefined) location.hash = listHref(params);
  };

  const pickedIds = () => memosRef.current.filter((m) => canPick(m) && picked.has(m.id)).map((m) => m.id);
  const BULK_WARN = (n: number) => `選んだ ${n} 件のメモの本文を暗号化します。\n・題・ヘッダー画像・タグ・プロジェクト・日時は暗号化されません\n・いまの本文は、サーバーの履歴・検索の索引からも消えます（元に戻せません）\n・メモパスワードと回復コードの両方を失うと、本文は戻せません\n・AI（エージェント）には本文を読ませません`;
  const confirmBulk = () => {
    const ids = pickedIds();
    if (!ids.length) return;
    ask(BULK_WARN(ids.length), () => void runBulk(ids), `${ids.length} 件を暗号化する`, "approve");
  };
  /** 鍵の用意（初回はメモパスワードと回復コード → 開錠）→ 確認 → 1件ずつ暗号化 */
  const startBulk = async () => {
    if (!pickedIds().length) return;
    setBusy("保存を確かめています…");
    let next: "setup" | "unlock" | "confirm" = "confirm";
    try {
      await memoSync.run();
      if (memoSync.status.offline) return void toast("E2EE & Lock は、つながっているときにかけられる", "error");
      setBusy("鍵を確かめています…");
      const ks = await vault.loadKeyring();
      next = !ks.keyring ? "setup" : !vault.isUnlocked() ? "unlock" : "confirm";
    } catch (e) {
      return void toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(null);
    }
    if (next === "confirm") confirmBulk();
    else setSheet(next);
  };
  const runBulk = async (ids: number[]) => {
    setBusy(`暗号化しています… 0/${ids.length}`);
    try {
      const res = await bulkEncrypt(ids, (i, total) => setBusy(`暗号化しています… ${i}/${total}`));
      setBump((x) => x + 1);
      if (res.failed.length === 0) {
        toast(`${res.done.length} 件を暗号化した`);
        leaveSelect();
      } else {
        // できなかったものは選んだままにして、やり直せるようにする
        setPicked(new Set(res.failed.map((f) => f.id)));
        toast(`${res.done.length} 件を暗号化した。${res.failed.length} 件はできなかった（${res.failed[0].reason}）`, "error");
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(null);
    }
  };

  // 親が一覧にあるメモは親の下にたたむ。ただしピン留めしたメモは子でもたたまず、一覧の一番上に出す。探しているときは全部そのまま並べる
  const memos = filterMemos(list?.memos ?? [], filter);
  const flat = !!q.trim() || selecting;
  const memosRef = useRef(memos);
  memosRef.current = memos;
  const selectable = memos.filter(canPick);
  const pickedNow = selectable.filter((m) => picked.has(m.id));
  const kids = new Map<number, MemoSummary[]>();
  const shown = new Set(memos.map((m) => m.id));
  for (const m of sortMemos(memos, sort)) if (!flat && !m.pinned && m.parentId && shown.has(m.parentId)) kids.set(m.parentId, [...(kids.get(m.parentId) ?? []), m]);
  const tops = memos.filter((m) => flat || m.pinned || !m.parentId || !shown.has(m.parentId));
  const authors = [...new Set((list?.memos ?? []).map((m) => m.author).filter((a): a is string => !!a))];
  const nFilter = filterCount(filter) + projects.length + tags.length + Number(archived);

  const parts = [...(archived ? ["アーカイブ"] : []), ...(projects.length ? [projects.map((p) => p || "未仕訳").join("・")] : []), ...(tags.length ? [tags.map((t) => `#${t}`).join(tagMode === "or" && tags.length > 1 ? " または " : " ")] : [])];
  const heading = parts.length ? parts.join(" / ") : "すべてのメモ";

  return (
    <div className={`h-full ${RAIL}`}>
      <div className="mx-auto flex h-full w-full max-w-[520px] flex-col md:max-w-none">
        <div className="flex min-h-0 flex-1">
          <main className={`min-w-0 flex-col lg:w-[360px] lg:flex-none lg:border-r lg:border-line 2xl:w-[420px] ${route === undefined ? "flex flex-1" : "hidden lg:flex"}`}>
            <PageHead title="メモ" onPlus={() => (location.hash = newHref)} plusLabel="新しいメモ" settings />
            <div className="flex justify-end px-4 empty:hidden"><SyncBadge /></div>
            {heading !== "すべてのメモ" && <div className="truncate px-5 pb-1 text-[12.5px] font-semibold text-ink-2">{heading}</div>}
            <div className="flex items-center gap-2 px-4 pb-2">
              <label className="relative flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg bg-chip px-3 text-mute">
                <Icon name="search" size={15} />
                <span className="sr-only">メモを探す</span>
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="探す" className="w-full min-w-0 flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-mute" />
              </label>
              <PopButton icon="sort" label="並び替え" active={sort !== DEFAULT_SORT}>
                {(close) =>
                  SORTS.map((o) => (
                    <button key={o.id} role="menuitemradio" aria-checked={sort === o.id} onClick={() => (setSort(o.id), close())} className={ROW}>
                      <span className="flex-1">{o.label}</span>
                      {sort === o.id && <Glyph name="check" size={16} />}
                    </button>
                  ))
                }
              </PopButton>
              <PopButton icon="filter" label="絞り込み" active={nFilter > 0} dot={nFilter > 0} wide>
                {() => {
                  // 項目が多いので、最初に分類（基本・プロジェクト・タグ・書き手）を選び、その分類の中身だけを出す
                  const tabs = [
                    { id: "basic" as const, label: "基本", n: Number(filter.pinned) + Number(filter.secret) + Number(archived) },
                    ...(list && (list.projects.length > 0 || projects.length > 0) ? [{ id: "project" as const, label: "プロジェクト", n: projects.length }] : []),
                    ...(list && (list.tags.length > 0 || tags.length > 0) ? [{ id: "tag" as const, label: "タグ", n: tags.length }] : []),
                    ...(authors.length > 1 ? [{ id: "author" as const, label: "書き手", n: filter.author ? 1 : 0 }] : []),
                  ];
                  const cur = tabs.some((x) => x.id === facetTab) ? facetTab : "basic";
                  return (
                    <>
                      <div role="tablist" aria-label="絞り込みの分類" className="flex flex-wrap gap-1 px-2.5 pb-1.5 pt-1">
                        {tabs.map((x) => (
                          <button key={x.id} role="tab" aria-selected={cur === x.id} onClick={() => setFacetTab(x.id)} className={`flex min-h-7 items-center gap-1 rounded-pill px-2.5 text-[12px] ${cur === x.id ? "bg-ink font-semibold text-paper" : "bg-chip text-ink-2 hover:bg-line/60"}`}>
                            {x.label}
                            {x.n > 0 && <span className={`rounded-full px-1.5 text-[10.5px] font-semibold tabular-nums ${cur === x.id ? "bg-paper/25" : "bg-ink text-paper"}`}>{x.n}</span>}
                          </button>
                        ))}
                      </div>
                      <div role="tabpanel" className="border-t border-line pt-1">
                        {cur === "basic" && (
                          <>
                            <button role="menuitemcheckbox" aria-checked={filter.pinned} onClick={() => setFilter({ ...filter, pinned: !filter.pinned })} className={ROW}>
                              <Glyph name="pin" size={16} />
                              <span className="flex-1">ピン留め</span>
                              {filter.pinned && <Glyph name="check" size={16} />}
                            </button>
                            <button role="menuitemcheckbox" aria-checked={filter.secret} onClick={() => setFilter({ ...filter, secret: !filter.secret })} className={ROW}>
                              <E2eeIcon size={16} />
                              <span className="flex-1">E2EE</span>
                              {filter.secret && <Glyph name="check" size={16} />}
                            </button>
                            <button role="menuitemcheckbox" aria-checked={archived} onClick={toggleArchived} className={ROW}>
                              <Glyph name="archive" size={16} />
                              <span className="flex-1">アーカイブ</span>
                              {archived && <Glyph name="check" size={16} />}
                            </button>
                          </>
                        )}
                        {cur === "project" && list && <ProjectPanel list={list} projects={projects} toggle={(p) => toggleIn("project", p)} />}
                        {cur === "tag" && list && <TagPanel list={list} tags={tags} mode={tagMode} toggle={(t) => toggleIn("tag", t)} setMode={setTagMode} />}
                        {cur === "author" &&
                          authors.map((a) => (
                            <button key={a} role="menuitemradio" aria-checked={filter.author === a} onClick={() => setFilter({ ...filter, author: filter.author === a ? null : a })} className={ROW}>
                              <Author a={a} size={16} />
                              <span className="min-w-0 flex-1 truncate">{a}</span>
                              {filter.author === a && <Glyph name="check" size={16} />}
                            </button>
                          ))}
                      </div>
                      {nFilter > 0 && (
                        <button role="menuitem" onClick={clearFilter} className={`${ROW} border-t border-line text-mute`}>
                          <Glyph name="close" size={16} />
                          絞り込みをすべて外す
                        </button>
                      )}
                    </>
                  );
                }}
              </PopButton>
              {/* まとめて操作（E2EE 化）: 押すと選ぶモード */}
              <button
                type="button"
                onClick={startSelect}
                aria-pressed={selecting}
                aria-label={selecting ? "選ぶのをやめる" : "メモを選ぶ"}
                title={selecting ? "選ぶのをやめる" : "メモを選ぶ"}
                className={`flex h-9 w-9 flex-none items-center justify-center rounded-lg ${selecting ? "bg-ink text-paper" : "bg-chip text-mute"}`}
              >
                <Glyph name="select" size={17} />
              </button>
            </div>
            <div className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-6">
              {error && <div className="mx-4 mt-2 rounded-lg bg-orange-soft px-3 py-2 text-xs text-orange-ink" role="alert">{error}</div>}
              {!list && !error && <Skeleton />}
              {list && memos.length === 0 && (
                <div className="flex flex-col items-center gap-3 px-6 pt-16 text-center">
                  <div className="text-mute"><Icon name="memo" size={32} /></div>
                  <div className="text-sm text-mute">{archived && sync.offline ? "アーカイブしたメモは、つながっているときに見られます" : q || nFilter > 0 ? "当てはまるメモはありません" : archived ? "アーカイブしたメモはありません" : "まだメモがありません"}</div>
                  {!q && !archived && nFilter === 0 && <a href={newHref} className="rounded-pill bg-ink px-4 py-2 text-sm font-semibold text-paper no-underline">書きはじめる</a>}
                </div>
              )}
              {list &&
                groupMemos(tops, sort).map(([label, items]) => (
                  <section key={label} className="pt-3">
                    <div className="px-5 pb-1 text-[11px] font-semibold tracking-wide pl-label">{label}</div>
                    <ul className="m-0 list-none p-0">
                      {items.map((m) => (
                        <li key={m.id}>
                          <MemoNode m={m} kids={kids} onChanged={() => setBump((x) => x + 1)} currentId={currentId} pick={selecting ? { picked, toggle: (id) => setPicked((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; }) } : undefined} />
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
            </div>
            {selecting && (
              <div className="flex items-center gap-2 border-t border-line bg-panel px-3 py-2.5" role="toolbar" aria-label="選んだメモの操作">
                <button type="button" onClick={leaveSelect} aria-label="選ぶのをやめる" title="選ぶのをやめる" className="flex size-9 flex-none items-center justify-center rounded-lg text-ink-2 hover:bg-chip">
                  <Glyph name="close" size={17} />
                </button>
                <span className="min-w-0 flex-1 truncate text-[13px] tabular-nums" role="status" aria-live="polite">{pickedNow.length} 件を選択</span>
                <button type="button" disabled={selectable.length === 0} onClick={() => setPicked(pickedNow.length === selectable.length ? new Set() : new Set(selectable.map((m) => m.id)))} className="flex-none text-[12px] text-ink-2 underline disabled:opacity-40">
                  {selectable.length > 0 && pickedNow.length === selectable.length ? "選びなおす" : "すべて選ぶ"}
                </button>
                <button type="button" disabled={pickedNow.length === 0} onClick={() => void startBulk()} className="flex h-9 flex-none items-center gap-1.5 rounded-pill bg-approve px-4 text-[13px] font-semibold text-on-approve disabled:opacity-40">
                  <E2eeIcon size={15} />
                  E2EE化
                </button>
              </div>
            )}
          </main>

          {/* 広い画面: 右にメモの中（開いていなければ案内）。狭い画面は、開いているときだけ全画面 */}
          <section className={`min-h-0 min-w-0 flex-1 ${route === undefined ? "hidden lg:flex" : "flex"}`} aria-label="メモの中">
            {route === undefined ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-mute">
                <Icon name="memo" size={32} />
                <div className="text-sm">一覧からメモを選ぶか、＋で書きはじめます</div>
              </div>
            ) : (
              <Suspense fallback={<AmoebaLoader />}>
                <MemoPage key={editorKey} id={route} />
              </Suspense>
            )}
          </section>
        </div>
        <div className={route === undefined ? "contents" : "hidden lg:contents"}>
          <Nav current="#/memos" />
        </div>
      </div>
      {busy && <BusyVeil label={busy} />}
      {confirmNode}
      {sheet === "setup" && (
        <SetupSheet
          onClose={() => setSheet(null)}
          onDone={() => {
            setSheet(null);
            confirmBulk();
          }}
        />
      )}
      {sheet === "unlock" && (
        <Sheet title="メモの鍵を開く" onClose={() => setSheet(null)}>
          {secretWarning}
          <UnlockPanel
            onUnlocked={() => {
              setSheet(null);
              confirmBulk();
            }}
          />
        </Sheet>
      )}
    </div>
  );
}
