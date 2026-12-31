// 端末とサーバーの同期（メモ・タスク・vault）の様子を、上のバーの「接続の状況」にまとめる純関数。
// 以前は各画面に「同期できない · 未同期 0 件」のような札を出していた。いまは上のバーのアイコン1つに集める。

export interface SyncLike {
  pending: number;
  syncing: boolean;
  /** 最後の同期が通信で失敗した */
  offline: boolean;
  error: string | null;
}

export interface SyncSummary {
  /** ok: 全部同期済み / wait: 同期待ち・同期中・オフライン / error: 同期できない */
  state: "ok" | "wait" | "error";
  /** 回している最中（アイコンの周りを回す） */
  syncing: boolean;
  pending: number;
  /** 画面に出す説明（種類ごとに1行） */
  detail: string;
}

/** 1種類ぶんの一言。何も無ければ null */
export function syncLine(s: SyncLike): string | null {
  if (s.offline) return s.pending ? `オフライン · 未同期 ${s.pending} 件` : null;
  if (s.error) return `同期できない · 未同期 ${s.pending} 件${s.error ? `（${s.error}）` : ""}`;
  if (s.pending) return `未同期 ${s.pending} 件`;
  return null;
}

export function summarizeSync(parts: { label: string; s: SyncLike }[]): SyncSummary {
  const lines: string[] = [];
  let error = false;
  let wait = false;
  let pending = 0;
  let syncing = false;
  for (const { label, s } of parts) {
    pending += s.pending;
    if (s.syncing) syncing = true;
    const line = syncLine(s);
    if (line) lines.push(`${label}: ${line}`);
    // オフラインは「同期できない」ではなく待ち（サーバーの接続の側が知らせる）。未同期が無ければ何も言わない
    if (s.offline) {
      if (s.pending) wait = true;
    } else if (s.error) error = true;
    else if (s.pending) wait = true;
  }
  const state = error ? "error" : wait || syncing ? "wait" : "ok";
  return { state, syncing, pending, detail: lines.length ? lines.join("\n") : syncing ? "同期しています" : "すべて同期済みです" };
}
