// タスクの chat で最後に選んだ相手を覚える。タスクごと（無ければ全体で最後に選んだ相手）。
const GLOBAL = "inkvault-chat-agent";
const perTask = (taskId: number) => `${GLOBAL}:${taskId}`;

type Store = Pick<Storage, "getItem" | "setItem">;

/** 開くときの相手。そのタスクで最後に選んだ相手 → 全体で最後に選んだ相手 → 無し（選んでもらう）。いまいない相手は飛ばす */
export function lastAgent(store: Store, taskId: number, available: string[]): string | null {
  for (const key of [perTask(taskId), GLOBAL]) {
    const id = store.getItem(key);
    if (id && available.includes(id)) return id;
  }
  return null;
}

export function rememberAgent(store: Store, taskId: number, id: string): void {
  store.setItem(perTask(taskId), id);
  store.setItem(GLOBAL, id);
}
