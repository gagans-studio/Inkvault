// エージェントが HTTP で書き込む窓口。POST /api/agent/<op>（op はメモの list・create、task.upsert など、受け渡しフォルダと同じ）。
// 本人確認は Authorization: Bearer <トークン>。トークンごとに書き手の名前が決まり、記録の「書いた人」になる。
// X-Inkvault-As で、1つのトークンの中の名乗り（「名前/名乗り」の形で記録）を足せる。
import { createHash, timingSafeEqual } from "node:crypto";
import type { AgentTokenStore } from "../agent-tokens";
import type { RouteContext } from "./context";

const AS_RE = /^[A-Za-z0-9._-]{1,40}$/;
const NAME_RE = /^[A-Za-z0-9._-]{1,40}$/;
const MAX_BODY = 1_000_000;
/** 失敗が続いたら全体を一時的に止める（トークンの総当たりを遅らせる） */
const FAIL_LIMIT = 20;
const FAIL_WINDOW_MS = 60_000;

/** 「名前=sha256(16進),…」→ 名前とハッシュの一覧。形の違うものは無視する */
export function parseAgentTokens(spec: string): { name: string; hash: Buffer }[] {
  const out: { name: string; hash: Buffer }[] = [];
  for (const part of spec.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    const hex = part.slice(i + 1).trim().toLowerCase();
    if (NAME_RE.test(name) && /^[0-9a-f]{64}$/.test(hex)) out.push({ name, hash: Buffer.from(hex, "hex") });
  }
  return out;
}

/** トークンの照合と失敗の数え上げ（HTTP の窓口と MCP が共通で使う）。通れば書き手の名前、だめなら返す Response の素 */
export function agentGuard(spec: string, store?: AgentTokenStore) {
  const fixed = parseAgentTokens(spec);
  let fails: number[] = [];
  return {
    /** 使える鍵が1つでもあるか（画面で発行した分も、環境変数の分も） */
    get enabled() {
      return fixed.length > 0 || (store?.active().length ?? 0) > 0;
    },
    check(header: string | undefined, now = Date.now()): { name: string } | { status: 401 | 429; error: string } {
      fails = fails.filter((t) => now - t < FAIL_WINDOW_MS);
      if (fails.length >= FAIL_LIMIT) return { status: 429, error: "失敗が続いたので少し待つ" };
      const m = /^Bearer\s+(\S+)$/i.exec(header ?? "");
      let found: string | null = null;
      let foundId: number | null = null;
      if (m) {
        const h = createHash("sha256").update(m[1]).digest();
        for (const t of fixed) if (timingSafeEqual(h, t.hash)) found = t.name; // 全部と比べる（早く抜けない）
        for (const t of store?.active() ?? []) {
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
      if (foundId !== null) store?.touch(foundId, now);
      return { name: found };
    },
  };
}

/** X-Inkvault-As を足した書き手の名前。形が違えば null */
export function authorOf(name: string, as: string | undefined): string | null {
  if (!as) return name;
  return AS_RE.test(as) ? `${name}/${as}` : null;
}

export function agentRoutes(ctx: RouteContext) {
  const { app, cfg } = ctx;
  const run = ctx.agentRun;
  const guard = ctx.agentGuard;

  app.post("/api/agent/:op", async (c) => {
    if (!run || !guard.enabled) return c.json({ ok: false, error: "HTTP の窓口は使えない" }, 404);
    const who = guard.check(c.req.header("Authorization"));
    if ("error" in who) return c.json({ ok: false, error: who.error }, who.status);
    const author = authorOf(who.name, c.req.header("X-Inkvault-As") || undefined);
    if (!author) return c.json({ ok: false, error: "X-Inkvault-As の形が違う" }, 400);
    const text = await c.req.text();
    if (text.length > MAX_BODY) return c.json({ ok: false, error: "依頼が大きすぎる" }, 413);
    let args: Record<string, unknown> = {};
    if (text.trim()) {
      try {
        const v = JSON.parse(text);
        if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("object");
        args = v as Record<string, unknown>;
      } catch {
        return c.json({ ok: false, error: "本文は JSON のオブジェクトにする" }, 400);
      }
    }
    try {
      return c.json({ ok: true, result: run(c.req.param("op"), args, author) });
    } catch (e) {
      const status = (e as { status?: number }).status;
      return c.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, (status && status >= 400 && status < 600 ? status : 500) as 400);
    }
  });
}
