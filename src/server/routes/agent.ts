// エージェントが HTTP で書き込む窓口。POST /api/agent/<op>（op はメモの list・create、task.upsert など、受け渡しフォルダと同じ）。
// 本人確認は Authorization: Bearer <トークン>。トークンごとに書き手の名前が決まり、記録の「書いた人」になる。
// X-Inkvault-As で、1つのトークンの中の名乗り（「名前/名乗り」の形で記録）を足せる。
import { createHash, timingSafeEqual } from "node:crypto";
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

export const isAgentPath = (path: string) => path.startsWith("/api/agent/");

export function agentRoutes(ctx: RouteContext) {
  const { app, cfg } = ctx;
  const run = ctx.agentRun;
  const tokens = parseAgentTokens(cfg.agentTokens);
  let fails: number[] = [];
  const blocked = (now: number) => {
    fails = fails.filter((t) => now - t < FAIL_WINDOW_MS);
    return fails.length >= FAIL_LIMIT;
  };
  const who = (header: string | undefined): string | null => {
    const m = /^Bearer\s+(\S+)$/i.exec(header ?? "");
    if (!m) return null;
    const h = createHash("sha256").update(m[1]).digest();
    let found: string | null = null;
    for (const t of tokens) if (timingSafeEqual(h, t.hash)) found = t.name; // 全部と比べる（早く抜けない）
    return found;
  };

  app.post("/api/agent/:op", async (c) => {
    if (!run || !tokens.length) return c.json({ ok: false, error: "HTTP の窓口は使えない" }, 404);
    const now = Date.now();
    if (blocked(now)) return c.json({ ok: false, error: "失敗が続いたので少し待つ" }, 429);
    const name = who(c.req.header("Authorization"));
    if (!name) {
      fails.push(now);
      return c.json({ ok: false, error: "トークンが違う" }, 401);
    }
    const as = c.req.header("X-Inkvault-As") ?? "";
    if (as && !AS_RE.test(as)) return c.json({ ok: false, error: "X-Inkvault-As の形が違う" }, 400);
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
      return c.json({ ok: true, result: run(c.req.param("op"), args, as ? `${name}/${as}` : name) });
    } catch (e) {
      const status = (e as { status?: number }).status;
      return c.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, (status && status >= 400 && status < 600 ? status : 500) as 400);
    }
  });
}
