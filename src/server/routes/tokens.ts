// 設定画面から、エージェントのトークンを発行・失効する（アプリのログイン＝Tailscale の本人確認で守られる通常の API）。
// /api/agent/ の外に置く: エージェントのトークンでは、自分の鍵を増やしたり消したりできない。
import { AgentTokenError } from "../agent-tokens";
import type { RouteContext } from "./context";

export function tokensRoutes({ app, agentTokens }: RouteContext) {
  app.get("/api/tokens", (c) => c.json({ tokens: agentTokens.list() }));

  app.post("/api/tokens", async (c) => {
    const b = await c.req.json<{ name?: unknown }>().catch(() => ({}) as { name?: unknown });
    try {
      return c.json({ ok: true, ...agentTokens.create(typeof b.name === "string" ? b.name : "") });
    } catch (e) {
      if (e instanceof AgentTokenError) return c.json({ ok: false, error: e.message }, 400);
      throw e;
    }
  });

  app.delete("/api/tokens/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || !agentTokens.revoke(id)) return c.json({ ok: false, error: "そのトークンは無い" }, 404);
    return c.json({ ok: true });
  });
}
