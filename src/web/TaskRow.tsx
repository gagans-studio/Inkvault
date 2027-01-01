// タスクの行（一覧・ツリーで共通）
import { ing, Dots } from "./dots";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AppTask, AppTaskStatus, Snapshot } from "../shared/types";
import { FolderIcon, json } from "./memo-light";
import { fetchTask } from "./task-db";
import { openTaskMenu } from "./taskmenu";
import { Glyph } from "./sheet";
import { CopyRef, useLongPress } from "./touch";
import { Author } from "./author";
import { localDay, tzOffsetMs } from "../shared/time";

/** 状態は2つ（Todo・Done）。未読は状態ではなく印 */
export const STATUS_LABEL: Record<AppTaskStatus, string> = { todo: "Todo", done: "Done" };

export const OPEN: AppTaskStatus[] = ["todo"];

export const SOURCE_LABEL: Record<string, string> = { mail: "メール", beeper: "Beeper", ops: "ops", app: "", digest: "まとめ", kanban: "カンバン", perm: "承認", note: "メモ", github: "GitHub" };

export const STATUS_DOT: Record<AppTaskStatus, string> = {
  todo: "var(--color-ink)",
  done: "var(--color-dot-done)",
};

/** 見直しが要る: 期日が無い Todo で、見直しの日が来た（寝かせていても、その日が来たら出る） */
export const needsReview = (t: Pick<AppTask, "status" | "due" | "reviewAt">, now = Date.now()) => t.status === "todo" && !t.due && !!t.reviewAt && t.reviewAt <= today(now);

/** 寝かせ中（見直しの日まで）。期日なしの列に薄く出す */
export const isSleeping = (t: Pick<AppTask, "status" | "due" | "slept" | "reviewAt">, now = Date.now()) => t.status === "todo" && !t.due && t.slept && !!t.reviewAt && t.reviewAt > today(now);

/** 状態の色 */
export const taskDot = (t: Pick<AppTask, "status">) => STATUS_DOT[t.status];

/** 今日の YYYY-MM-DD */
/** 期限順の区切り */
export function dueBucket(due: string | null, now = Date.now()): string {
  if (!due) return "期日なし";
  const t = today(now);
  if (due < t) return "期限切れ";
  if (due === t) return "今日";
  if (due === today(now + 86_400_000)) return "明日";
  const j = new Date(now + tzOffsetMs(now));
  const dow = (j.getUTCDay() + 6) % 7;
  const sunday = new Date(Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate() - dow + 6)).toISOString().slice(0, 10);
  return due <= sunday ? "今週" : "来週以降";
}
export const BUCKETS = ["期限切れ", "今日", "明日", "今週", "来週以降", "期日なし"];
export const BUCKET_CLS: Record<string, string> = { 期限切れ: "text-red-ink", 今日: "text-orange-ink" };

export function today(now = Date.now()): string {
  return localDay(now);
}

/** 期日の見せ方: 過ぎた（赤）・今日（橙）・明日・日付 */
export function dueLabel(due: string | null, now = Date.now()): { text: string; tone: "late" | "today" | "soon" | "later" } | null {
  if (!due) return null;
  const t = today(now);
  const tomorrow = today(now + 86_400_000);
  if (due < t) return { text: `${Number(due.slice(5, 7))}/${Number(due.slice(8, 10))} 期限切れ`, tone: "late" };
  if (due === t) return { text: "今日まで", tone: "today" };
  if (due === tomorrow) return { text: "明日まで", tone: "soon" };
  return { text: `${Number(due.slice(5, 7))}/${Number(due.slice(8, 10))}`, tone: "later" };
}

export const DUE_CLS = { late: "text-red-ink font-semibold", today: "text-orange-ink font-semibold", soon: "text-ink-2", later: "text-mute" } as const;

/** 承認（コマンドの許可）を待っているタスクの id。AppTasks が数秒おきに更新し、丸（CheckDot）が読む */
let waitingIds = new Set<number>();
const waitingSubs = new Set<() => void>();
export function setWaitingApproval(ids: number[]): void {
  if (ids.length === waitingIds.size && ids.every((n) => waitingIds.has(n))) return;
  waitingIds = new Set(ids);
  for (const f of waitingSubs) f();
}
function useWaiting(id: number): boolean {
  return useSyncExternalStore(
    (f) => {
      waitingSubs.add(f);
      return () => void waitingSubs.delete(f);
    },
    () => waitingIds.has(id),
    () => false,
  );
}

/** 状態の丸。押すだけで完了（完了なら「やる」に戻す）。開いているサブタスクがあれば、その数を中に出す。周りも押せる */
export function CheckDot({ t, onToggle, pop = false }: { t: AppTask; onToggle: () => void; pop?: boolean }) {
  const done = t.status === "done";
  const n = done ? 0 : (t.openChildren ?? 0);
  // 承認待ち: 丸が橙に脈打ち、外へ波が広がる（styles.css の gh-await）。完了済みには出さない
  const waiting = useWaiting(t.id) && !done;
  return (
    <button
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggle();
      }}
      aria-label={done ? `「${t.title}」をやるに戻す` : `「${t.title}」を完了にする${n ? `（サブタスク ${n} 件）` : ""}${waiting ? "（承認待ち）" : ""}`}
      title={waiting ? "承認待ち: エージェントがあなたの許可を待っています" : undefined}
      className={`-m-1 flex flex-none items-center justify-center p-1 ${waiting ? "gh-await" : ""}`}
    >
      {/* 見た目の丸（36px。元は約 48px）。押せる範囲は、周りを足して 44px */}
      <span
        className={`${waiting ? "gh-await-dot" : ""} flex size-9 items-center justify-center rounded-full border-2 font-bold tabular-nums leading-none ${n > 9 ? "text-[10px]" : "text-[12px]"} ${done && pop ? "gh-pop" : ""}`}
        style={{ borderColor: waiting ? "var(--color-orange)" : taskDot(t), background: done ? taskDot(t) : "transparent", color: done ? "var(--color-paper)" : "var(--color-ink-2)" }}
      >
        {done ? "✓" : waiting ? "!" : n ? (n > 99 ? "99" : n) : ""}
      </span>
    </button>
  );
}

/** 一覧の1行。左の大きな丸を押すだけで完了。長押し（PC は右クリック）でメニュー（開く・完了・期日・削除） */
export function TaskRow({ t, selected, href, onToggle, snap, expand, onChanged }: { t: AppTask; selected: boolean; href: string; onToggle: () => void; snap: Snapshot | null; expand?: { open: boolean; onToggle: () => void }; onChanged?: () => void }) {
  const press = useLongPress(() => openTaskMenu(t, onChanged));
  // 完了にするとき、丸が埋まって、行が上（Done today の方）へ消えていく。そのあとで完了にする
  const [leaving, setLeaving] = useState(false);
  const row = useRef<HTMLAnchorElement>(null);
  const complete = () => {
    if (t.status !== "todo" || leaving || matchMedia("(prefers-reduced-motion: reduce)").matches) return onToggle();
    const el = row.current;
    if (el) {
      el.style.maxHeight = `${el.offsetHeight}px`;
      void el.offsetHeight; // 縮める前の高さを確定させる
    }
    setLeaving(true);
    setTimeout(onToggle, 380);
    // 失敗して行が残ったときは戻す
    setTimeout(() => setLeaving(false), 3000);
  };
  const d = dueLabel(t.due);
  const src = t.source === "imported" ? "" : (SOURCE_LABEL[t.source] ?? t.source);
  return (
    <a ref={row} href={href} {...press} aria-current={selected ? "page" : undefined} className={`mx-2 flex min-w-0 select-none items-start gap-3 rounded-lg py-2.5 pl-4 pr-2.5 text-ink no-underline [-webkit-touch-callout:none] ${selected ? "bg-chip" : "hover:bg-chip/60"} ${isSleeping(t) ? "opacity-55" : ""} ${leaving ? "gh-leave" : ""}`} style={leaving ? { maxHeight: 0 } : undefined}>
      <span className="pt-0.5"><CheckDot t={leaving ? { ...t, status: "done" } : t} onToggle={complete} pop={leaving} /></span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={`flex items-baseline gap-1.5 text-[14px] leading-snug ${t.status === "done" ? "text-mute line-through" : t.unread ? "font-bold" : "font-medium"}`}>
          {t.title}
          {t.replyMuted && t.status === "todo" && <span className="flex-none self-center text-mute" role="img" aria-label="返事待ちをミュート中" title="返事待ちをミュート中"><Glyph name="mute" size={12} /></span>}
        </span>
        <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-mute">
          <Author a={t.createdBy} size={16} />
          {t.ref && <CopyRef text={t.ref} className="font-mono text-[10.5px]" />}
          {d && <span className={DUE_CLS[d.tone]}>{d.text}</span>}
          {isSleeping(t) && <span>寝かせ中 {Number(t.reviewAt!.slice(5, 7))}/{Number(t.reviewAt!.slice(8, 10))} まで</span>}
          {t.project && <span className="flex items-center gap-1"><FolderIcon size={11} />{t.project}</span>}
          {t.tags?.map((g) => <span key={g} className="text-blue">#{g}</span>)}
          {src && <span className="rounded bg-chip px-1.5 text-[10.5px]">{src}</span>}
        </span>
      </span>
      {expand && (
        <button
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            expand.onToggle();
          }}
          aria-expanded={expand.open}
          aria-label={`「${t.title}」のサブタスクを${expand.open ? "畳む" : "開く"}`}
          className="-my-1 -mr-1.5 flex size-8 flex-none items-center justify-center rounded-md text-mute hover:bg-chip hover:text-ink"
        >
          <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden="true" className={`transition-transform ${expand.open ? "rotate-90" : ""}`}><path d="M9 6l6 6-6 6" /></svg>
        </button>
      )}
    </a>
  );
}

/** 一覧に親も入っているサブタスクを外す（親の下に畳んで出すので） */
export function topLevel(ts: AppTask[], all: AppTask[] = ts): AppTask[] {
  const ids = new Set(all.map((t) => t.id));
  return ts.filter((t) => !t.parentId || !ids.has(t.parentId));
}

/** 一覧の1件。サブタスクがあれば普段は畳んでおき、開いたときに取りに行く（孫も同じように開ける） */
export function TaskNode({ t, snap, onToggle, onChanged, href = (x) => `#/todo/${x.id}`, selectedId = null, hideProject = false, flip = false }: { flip?: boolean; t: AppTask; snap: Snapshot | null; onToggle: (t: AppTask) => Promise<unknown> | void; onChanged?: () => void; href?: (t: AppTask) => string; selectedId?: number | null; hideProject?: boolean }) {
  const [open, setOpen] = useState(false);
  const [children, setChildren] = useState<AppTask[] | null>(null);
  const [bump, setBump] = useState(0);
  const has = (t.openChildren ?? 0) > 0;
  useEffect(() => {
    if (!open) return;
    fetchTask(t.id, { markRead: false })
      .then((r) => setChildren(r.links.children))
      .catch(() => setChildren([]));
  }, [open, t.id, t.openChildren, t.updatedAt, bump]);
  const row = hideProject ? { ...t, project: null } : t;
  return (
    <li data-flip={flip ? t.id : undefined}>
      <TaskRow t={row} selected={t.id === selectedId} href={href(t)} onToggle={() => onToggle(t)} onChanged={onChanged} snap={snap} expand={has || open ? { open, onToggle: () => setOpen((x) => !x) } : undefined} />
      {open && (
        <ul className="m-0 ml-6 list-none border-l border-line p-0">
          {children === null && <li className="px-5 py-1.5 text-[12px] text-mute">読み込み中<Dots /></li>}
          {children?.map((c) => (
            <TaskNode key={c.id} t={{ ...c, project: c.project === t.project ? null : c.project }} snap={snap} href={href} selectedId={selectedId} onToggle={(x) => Promise.resolve(onToggle(x)).then(() => setBump((b) => b + 1))} onChanged={() => { onChanged?.(); setBump((b) => b + 1); }} />
          ))}
        </ul>
      )}
    </li>
  );
}
