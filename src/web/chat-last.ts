// タスクの chat で最後に選んだ相手を覚える。タスクごと（無ければ全体で最後に選んだ相手）。
const GLOBAL = "inkvault-chat-agent";
const perTask = (taskId: number) => `${GLOBAL}:${taskId}`;

type Store = Pick<Storage, "getItem" | "setItem">;

/** タスクを立ち上げた書き手（createdBy。`hermes/reki` のような名乗りも）から、話せる相手の id を引く。人（app など）は null */
export function creatorAgent(createdBy: string | undefined, available: string[]): string | null {
  for (const part of (createdBy ?? "").split("/").reverse()) {
    const id = part.trim().toLowerCase();
    if (id && available.includes(id)) return id;
  }
  return null;
}

/** 開くときの相手。そのタスクで最後に話した相手 → そのタスクを立ち上げたエージェント → 全体で最後に選んだ相手 → 無し（選んでもらう）。いまいない相手は飛ばす */
export function lastAgent(store: Store, taskId: number, available: string[], createdBy?: string): string | null {
  const own = store.getItem(perTask(taskId));
  if (own && available.includes(own)) return own;
  const creator = creatorAgent(createdBy, available);
  if (creator) return creator;
  const id = store.getItem(GLOBAL);
  return id && available.includes(id) ? id : null;
}

export function rememberAgent(store: Store, taskId: number, id: string): void {
  store.setItem(perTask(taskId), id);
  store.setItem(GLOBAL, id);
}
