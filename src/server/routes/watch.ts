// 定期報告（cron などの見回りの結果）。投稿はエージェントの窓口（report.add）、ここは画面用（読む・既読にする）
import type { Context } from "hono";
import { CronReportError } from "../cron-reports";
import type { RouteContext } from "./context";

export function watchRoutes({ app, cronReports }: RouteContext) {
  if (!cronReports) return;
  const fail = (c: Context, e: unknown) => c.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, e instanceof CronReportError ? e.status : 500);
  const idOf = (c: Context) => {
    const id = Number(c.req.param("id"));
    if (!Number.isSafeInteger(id) || id <= 0) throw new CronReportError("不正な ID");
    return id;
  };

  app.get("/api/watch", (c) => {
    const q = c.req.query();
    return c.json({
      reports: cronReports.list({ job: q.job || undefined, author: q.author || undefined, status: q.status || undefined, unread: q.unread === "1", limit: Number(q.limit) || 50, before: Number(q.before) || undefined }),
      jobs: cronReports.jobs(),
      unread: cronReports.unreadCount(),
    });
  });
  app.get("/api/watch/:id", (c) => {
    try {
      return c.json(cronReports.get(idOf(c)));
    } catch (e) {
      return fail(c, e);
    }
  });
  // 既読（まとめては /api/watch/read-all。job を付けるとそのジョブだけ）
  app.post("/api/watch/read-all", async (c) => {
    const b = await c.req.json<{ job?: unknown }>().catch(() => ({}) as { job?: unknown });
    return c.json({ ok: true, count: cronReports.markAllRead(typeof b.job === "string" && b.job ? b.job : undefined) });
  });
  app.post("/api/watch/:id/read", (c) => {
    try {
      return c.json(cronReports.markRead(idOf(c)));
    } catch (e) {
      return fail(c, e);
    }
  });
  app.post("/api/watch/:id/unread", (c) => {
    try {
      return c.json(cronReports.markUnread(idOf(c)));
    } catch (e) {
      return fail(c, e);
    }
  });
}
