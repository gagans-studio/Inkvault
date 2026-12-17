// オフラインで押した操作（カードの判断・ルーティーンのチェック）を端末に覚えておき、つながったら順に送る。
// メモ・タスクは IndexedDB の写し（memo-sync / task-db）が受け持つ。ここは「あとから送れば足りる POST」だけ。
// 送り直しても結果が同じになる操作だけを入れる（カードの判断は、済みなら 404、チェックは日付つきで上書き）。

export interface QueuedRequest {
  id: string;
  at: number;
  url: string;
  body: string;
  /** カードの判断なら、そのカードの key。つながるまで列から伏せておく */
  card?: string;
}

export interface QueueEnv {
  storage: Pick<Storage, "getItem" | "setItem">;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
}

const KEY = "inkvault-offline-queue";
const MAX = 200;

export function readQueue(storage: QueueEnv["storage"]): QueuedRequest[] {
  try {
    const v = JSON.parse(storage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((q) => q && typeof q.url === "string" && typeof q.body === "string") : [];
  } catch {
    return [];
  }
}

function writeQueue(storage: QueueEnv["storage"], q: QueuedRequest[]) {
  try {
    storage.setItem(KEY, JSON.stringify(q.slice(-MAX)));
  } catch {
    /* 覚えられないだけ */
  }
}

/** つながらなかった（回線が無い・届かない）。サーバーが返した失敗とは区別する */
export const isNetworkError = (e: unknown) => e instanceof TypeError;

/** POST を送る。回線の失敗なら列に積んで "queued" を返す。サーバーの失敗はそのまま返す */
export async function postOrQueue(env: QueueEnv, url: string, payload: unknown, card?: string): Promise<{ queued: false; res: Response } | { queued: true }> {
  const body = JSON.stringify(payload);
  try {
    return { queued: false, res: await env.fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body }) };
  } catch (e) {
    if (!isNetworkError(e)) throw e;
    const q = readQueue(env.storage);
    q.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, at: Date.now(), url, body, ...(card ? { card } : {}) });
    writeQueue(env.storage, q);
    return { queued: true };
  }
}

export interface FlushResult {
  sent: number;
  /** サーバーに断られて捨てたもの（404 の「もう済み」は含めない） */
  rejected: { req: QueuedRequest; status: number; error: string }[];
  left: number;
}

let flushing: Promise<FlushResult> | null = null;

/** 溜まったものを古い順に送る。つながらない・サーバーの不調（5xx）で止め、残りは次の機会に */
export function flushQueue(env: QueueEnv): Promise<FlushResult> {
  if (flushing) return flushing;
  flushing = (async () => {
    const result: FlushResult = { sent: 0, rejected: [], left: 0 };
    let q = readQueue(env.storage);
    while (q.length) {
      const req = q[0];
      let res: Response;
      try {
        res = await env.fetch(req.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: req.body });
      } catch {
        break;
      }
      if (res.status >= 500) break;
      if (res.ok) result.sent++;
      else if (res.status !== 404) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        result.rejected.push({ req, status: res.status, error: b.error ?? `HTTP ${res.status}` });
      }
      // 送れた・済みだった・断られた、のどれでも列から外す（読み直して、送っている間に足されたものを失わない）
      q = readQueue(env.storage).filter((x) => x.id !== req.id);
      writeQueue(env.storage, q);
    }
    result.left = q.length;
    return result;
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}
