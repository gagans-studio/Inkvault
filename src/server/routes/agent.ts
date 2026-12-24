// エージェントの本人確認（MCP が使う）。Authorization: Bearer <トークン>。トークンは設定の画面で発行する（本体は SHA-256 だけを保存）。
// X-Inkvault-As で、1つのトークンの中の名乗り（「名前/名乗り」の形で記録）を足せる。
import { createHash, timingSafeEqual } from "node:crypto";
import type { AgentTokenStore } from "../agent-tokens";

const AS_RE = /^[A-Za-z0-9._-]{1,40}$/;
/** 失敗が続いたら全体を一時的に止める（トークンの総当たりを遅らせる） */
const FAIL_LIMIT = 20;
const FAIL_WINDOW_MS = 60_000;

/** トークンの照合と失敗の数え上げ。通れば書き手の名前、だめなら返す Response の素 */
export function agentGuard(store: AgentTokenStore) {
  let fails: number[] = [];
  return {
    check(header: string | undefined, now = Date.now()): { name: string } | { status: 401 | 429; error: string } {
      fails = fails.filter((t) => now - t < FAIL_WINDOW_MS);
      if (fails.length >= FAIL_LIMIT) return { status: 429, error: "失敗が続いたので少し待つ" };
      const m = /^Bearer\s+(\S+)$/i.exec(header ?? "");
      let found: string | null = null;
      let foundId: number | null = null;
      if (m) {
        const h = createHash("sha256").update(m[1]).digest();
        for (const t of store.active()) {
          if (timingSafeEqual(h, t.hash)) {
            found = t.name;
            foundId = t.id;
          }
        }
      }
      if (!found) {
        fails.push(now);
        return { status: 401, error: "トークンが違う" };
      }
      if (foundId !== null) store.touch(foundId, now);
      return { name: found };
    },
  };
}

/** X-Inkvault-As を足した書き手の名前。形が違えば null */
export function authorOf(name: string, as: string | undefined): string | null {
  if (!as) return name;
  return AS_RE.test(as) ? `${name}/${as}` : null;
}
