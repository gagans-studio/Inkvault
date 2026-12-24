// メモをまとめて E2EE 化する。1件ずつ、MemoPage の「暗号化する」と同じ手順（送り終えた版を読む → 本文を暗号化 → baseUpdatedAt 付きで PUT → 端末の写しに取り込む）。
// 1件の失敗（ほかで更新があった・未同期など）で止めず、最後に成功と失敗を数えて返す。
import type { Memo } from "../shared/types";
import { json } from "./memo-light";
import { memoSync } from "./memo-db";
import * as vault from "./memo-vault";

export interface BulkResult {
  done: number[];
  failed: { id: number; reason: string }[];
}

export async function bulkEncrypt(ids: number[], onProgress: (n: number, total: number) => void): Promise<BulkResult> {
  const out: BulkResult = { done: [], failed: [] };
  await memoSync.run();
  if (memoSync.status.offline) throw new Error("E2EE & Lock は、つながっているときにかけられる");
  for (const [i, id] of ids.entries()) {
    onProgress(i, ids.length);
    try {
      if (id < 0) throw new Error("まだ保存が済んでいない");
      // 送り終えている写しだけを使う（送っていない変更があるメモは、本文が古いまま暗号化されてしまう）
      const cur = await memoSync.synced(id);
      if (!cur) throw new Error("未同期の変更がある");
      if (cur.secret) throw new Error("すでに暗号化されている");
      const body = await vault.encrypt(id, cur.body);
      const m = await json<Memo>(await fetch(`/api/memos/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: true, body, baseUpdatedAt: cur.updatedAt }) }));
      await memoSync.adopt(m);
      out.done.push(id);
    } catch (e) {
      out.failed.push({ id, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  onProgress(ids.length, ids.length);
  return out;
}
