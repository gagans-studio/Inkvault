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

/** 開くときの会話の番号（相手ごと・タスクごとに最後に見ていたもの。無ければ最新）。1〜count の外なら最新 */
export function lastSession(store: Pick<Storage, "getItem">, taskId: number, agent: string, count: number): number {
  const n = Number(store.getItem(`inkvault-chat-session:${taskId}:${agent}`));
  return Number.isInteger(n) && n >= 1 && n <= count ? n : count;
}

export function rememberSession(store: Pick<Storage, "setItem">, taskId: number, agent: string, n: number): void {
  store.setItem(`inkvault-chat-session:${taskId}:${agent}`, String(n));
}

export function rememberAgent(store: Store, taskId: number, id: string): void {
  store.setItem(perTask(taskId), id);
  store.setItem(GLOBAL, id);
}
