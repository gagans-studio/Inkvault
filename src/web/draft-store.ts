// 入力欄の書きかけを、画面を離れても残す（localStorage。タスク・相手ごと）。空にしたら消す。
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const chatKey = (taskId: number, agent: string) => `inkvault-chat-input:${taskId}:${agent}`;
const replyKey = (taskId: number) => `inkvault-reply-input:${taskId}`;

const safe = (): Store | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

function read(key: string, store: Store | null = safe()): string {
  try {
    return store?.getItem(key) ?? "";
  } catch {
    return "";
  }
}
function write(key: string, text: string, store: Store | null = safe()): void {
  try {
    if (text.trim()) store?.setItem(key, text);
    else store?.removeItem(key);
  } catch {
    // 容量いっぱいなどで残せなくても、入力そのものは止めない
  }
}

export const loadChatInput = (taskId: number, agent: string, store?: Store) => read(chatKey(taskId, agent), store);
export const saveChatInput = (taskId: number, agent: string, text: string, store?: Store) => write(chatKey(taskId, agent), text, store);
export const loadReplyInput = (taskId: number, store?: Store) => read(replyKey(taskId), store);
export const saveReplyInput = (taskId: number, text: string, store?: Store) => write(replyKey(taskId), text, store);
