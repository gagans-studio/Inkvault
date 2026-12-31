// ホームのタスク一覧の区切り。上から AI working → Unread → Unreply →（見直し）→ Today → This week → This month → Later → No deadline。
// 1つのタスクは、いちばん上の1か所にだけ出す（working なら Unread や期日の区切りには出さない）。
import { localDay } from "./time";

export type HomeGroup = "working" | "unread" | "unreply" | "review" | "today" | "week" | "month" | "later" | "none";

/** 画面に出す順 */
export const HOME_GROUPS: HomeGroup[] = ["working", "unread", "unreply", "review", "today", "week", "month", "later", "none"];

export const HOME_GROUP_LABEL: Record<HomeGroup, string> = {
  working: "AI working",
  unread: "Unread",
  unreply: "Unreply",
  review: "見直し",
  today: "Today",
  week: "This week",
  month: "This month",
  later: "Later",
  none: "No deadline",
};

/** 期日（YYYY-MM-DD）から区切りを決める。今日まで（期限切れも）は today、明日〜今週の日曜は week、今月中は month、それより先は later */
export function dueGroup(due: string | null, now = Date.now()): "today" | "week" | "month" | "later" | "none" {
  if (!due) return "none";
  const today = localDay(now);
  if (due <= today) return "today";
  const [y, m, d] = today.split("-").map(Number);
  const dow = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; // 月曜 = 0
  const sunday = new Date(Date.UTC(y, m - 1, d + 6 - dow)).toISOString().slice(0, 10);
  if (due <= sunday) return "week";
  if (due.slice(0, 7) === today.slice(0, 7)) return "month";
  return "later";
}

export interface GroupableTask {
  id: number;
  due: string | null;
  unread: boolean;
  /** 返事待ち（Unreply）。省略は false */
  needsReply?: boolean;
}

/** タスクを区切りに振り分ける（元の並びは保つ。空の区切りは返さない） */
export function groupTasks<T extends GroupableTask>(
  tasks: T[],
  opts: { working: ReadonlySet<number>; isReview?: (t: T) => boolean; now?: number },
): { group: HomeGroup; tasks: T[] }[] {
  const by = new Map<HomeGroup, T[]>();
  for (const t of tasks) {
    const g: HomeGroup = opts.working.has(t.id) ? "working" : t.unread ? "unread" : t.needsReply ? "unreply" : opts.isReview?.(t) ? "review" : dueGroup(t.due, opts.now);
    by.set(g, [...(by.get(g) ?? []), t]);
  }
  return HOME_GROUPS.filter((g) => by.has(g)).map((group) => ({ group, tasks: by.get(group)! }));
}
