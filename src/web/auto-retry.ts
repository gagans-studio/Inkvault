// 読み込みに失敗したときの、自動の再読み込みの間隔と、エラーの言い換え。
// 最初は短い間隔で、失敗するたびに長くする（サーバーの再起動中などは数秒で戻るので、すぐ直る。長く落ちているときは叩きすぎない）。

/** 最初の待ち（秒） */
export const RETRY_FIRST = 3;
/** 待ちの上限（秒） */
export const RETRY_MAX = 60;

/** attempt 回目（0 から数える）の失敗のあとの待ち秒数。3 → 6 → 12 → 24 → 48 → 60 → 60… */
export function retryDelay(attempt: number): number {
  const n = Math.max(0, Math.trunc(attempt) || 0);
  return Math.min(RETRY_MAX, RETRY_FIRST * 2 ** Math.min(n, 10));
}

/** 画面に出す言い換え。HTTP 502 などの素の文は、何が起きているか分かる文にする */
export function friendlyError(message: string): { title: string; detail: string } {
  const m = /HTTP (\d{3})/.exec(message);
  const code = m ? Number(m[1]) : 0;
  if (code === 502 || code === 503 || code === 504) return { title: "サーバーにつながりません", detail: `HTTP ${code}（再起動中か、一時的に応答していません）` };
  if (code === 429) return { title: "アクセスが集中しています", detail: "HTTP 429（少し待ってから読み直します）" };
  if (code >= 500) return { title: "サーバーで問題が起きています", detail: `HTTP ${code}` };
  if (code === 408 || /timeout|timed out|abort/i.test(message)) return { title: "応答が遅れています", detail: message };
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(message)) return { title: "ネットワークにつながっていません", detail: message };
  return { title: "読み込めませんでした", detail: message };
}
