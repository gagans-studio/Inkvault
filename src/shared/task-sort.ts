// タスク一覧の並び替え。サーバー（SQL）と端末の写し（JS）で同じ順になる基準。
// due は期日が近い順（期日なしは後ろ）。画面では期日で区切る。
import type { AppTask } from "./types";

export const TASK_SORTS = [
  { id: "due", label: "期日が近い順" },
  { id: "updated", label: "更新が新しい順" },
  { id: "created", label: "作成が新しい順" },
  { id: "title", label: "題名順" },
] as const;
export type TaskSort = (typeof TASK_SORTS)[number]["id"];
export const DEFAULT_TASK_SORT: TaskSort = "due";

export function isTaskSort(v: unknown): v is TaskSort {
  return TASK_SORTS.some((s) => s.id === v);
}

export function sortTasks<T extends Pick<AppTask, "id" | "due" | "title" | "createdAt" | "updatedAt">>(tasks: T[], sort: TaskSort): T[] {
  const by: Record<TaskSort, (a: T, b: T) => number> = {
    due: (a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || b.updatedAt - a.updatedAt,
    updated: (a, b) => b.updatedAt - a.updatedAt || b.id - a.id,
    created: (a, b) => b.createdAt - a.createdAt || b.id - a.id,
    title: (a, b) => a.title.localeCompare(b.title, "ja", { sensitivity: "base" }) || a.id - b.id,
  };
  return [...tasks].sort(by[sort]);
}
