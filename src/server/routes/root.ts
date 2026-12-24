// 本人確認の設定（設定の「セキュリティ」）。inkvault-rootd への中継
import { type Context } from "hono";
import { requireRootLogin } from "../auth";
import { ownerAuth, rootStatus } from "../root";
import type { RouteContext } from "./context";

export function rootRoutes({ app, cfg, rootd }: RouteContext) {
  // Tailscale の入口から来た VPS の外の本人が必須。パスワードは inkvault-rootd（root）が照合する。ここでは保存もログもしない。
  app.use("/api/root/*", requireRootLogin(cfg));
  app.use("/api/root/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    return next();
  });
  const rootFail = (c: Context, e: unknown) => c.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
  const by = (c: Context) => String(c.get("loginName" as never) ?? "");
  // ---- 本人確認の設定（設定の「セキュリティ」）----
  // パスワードの変更・方式の切り替え・指紋の登録と削除。inkvault-rootd は依頼（表）にしないので、表にもエージェントにも出ない。
  // 新しいパスワードも指紋の返事も、ここでは保存もログもしない
  app.get("/api/root/security", async (c) => {
    if (!rootd) return c.json({ ok: false, error: "inkvault-rootd は使えない" }, 404);
    try {
      const r = await rootd.call({ op: "security" });
      return c.json(r, r.ok ? 200 : rootStatus(r));
    } catch (e) {
      return rootFail(c, e);
    }
  });
  app.post("/api/root/security/:action", async (c) => {
    if (!rootd) return c.json({ ok: false, error: "inkvault-rootd は使えない" }, 404);
    const action = c.req.param("action");
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
    const auth = ownerAuth(body) ?? {};
    let req: Record<string, unknown>;
    if (action === "challenge") req = { op: "auth_challenge" };
    else if (action === "password") req = { op: "password_change", new_password: body.new_password, ...auth };
    else if (action === "passkey") req = { op: "passkey_register", register: body.register, ...auth };
    else if (action === "passkey-delete") req = { op: "passkey_delete", key_id: body.key_id, ...auth };
    else if (action === "method") req = { op: "auth_method", method: body.method, ...auth };
    else return c.json({ ok: false, error: "知らない操作" }, 404);
    try {
      const r = await rootd.call({ ...req, by: by(c) });
      return c.json(r, r.ok ? 200 : rootStatus(r));
    } catch (e) {
      return rootFail(c, e);
    }
  });
}
