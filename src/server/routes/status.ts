// つなぎ先の様子（ホームの上のバーが読む）
import type { RouteContext } from "./context";

export function statusRoutes({ app, status }: RouteContext) {
  app.get("/api/status", (c) => c.json({ ok: true, services: status?.list() ?? [] }));
}
