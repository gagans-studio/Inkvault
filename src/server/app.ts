import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { requireLogin, sameOriginWrites, SECURITY_HEADERS } from "./auth";
import type { Config } from "./config";
import type { Hub } from "./hub";
import type { Store } from "./store";
import type { AppServices, RouteContext } from "./routes/context";
import { liveRoutes } from "./routes/live";
import { aboutRoutes } from "./routes/about";
import { cardsRoutes } from "./routes/cards";
import { reportsRoutes } from "./routes/reports";
import { sharesRoutes } from "./routes/shares";
import { tasksRoutes } from "./routes/tasks";
import { taskChatRoutes } from "./routes/task-chat";
import { beeperRoutes } from "./routes/beeper";
import { browserRoutes } from "./routes/browser";
import { memosRoutes } from "./routes/memos";
import { projectsRoutes } from "./routes/projects";
import { habitsRoutes } from "./routes/habits";
import { pushRoutes } from "./routes/push";
import { statusRoutes } from "./routes/status";
import { attachmentsRoutes } from "./routes/attachments";
import { agentGuard } from "./routes/agent";
import { mcpRoutes } from "./routes/mcp";
import { oauthRoutes } from "./routes/oauth";
import { tokensRoutes } from "./routes/tokens";
import { AgentTokenStore } from "./agent-tokens";
import { OAuthStore } from "./oauth";

export type { AppServices } from "./routes/context";

export function createApp(cfg: Config, hub: Hub, store: Store, webRoot: string, services: AppServices = {}) {
  const app = new Hono();
  app.use("*", requireLogin(cfg));
  app.use("*", sameOriginWrites());
  app.use("*", async (c, next) => {
    await next();
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!c.res.headers.has(k)) c.header(k, v);
  });

  // API の返事はキャッシュさせない（ブラウザ・インストールしたアプリのどこでも、古い一覧を見せない）
  app.use("/api/*", async (c, next) => {
    await next();
    if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
  });

  const agentTokens = new AgentTokenStore(store.db);
  const oauth = new OAuthStore(store.db, agentTokens);
  const ctx: RouteContext = { ...services, app, cfg, hub, store, agentTokens, oauth, agentGuard: agentGuard(agentTokens) };
  liveRoutes(ctx);
  aboutRoutes(ctx);
  cardsRoutes(ctx);
  reportsRoutes(ctx);
  sharesRoutes(ctx);
  tasksRoutes(ctx);
  taskChatRoutes(ctx);
  beeperRoutes(ctx);
  browserRoutes(ctx);
  memosRoutes(ctx);
  projectsRoutes(ctx);
  habitsRoutes(ctx);
  pushRoutes(ctx);
  statusRoutes(ctx);
  attachmentsRoutes(ctx);
  mcpRoutes(ctx);
  tokensRoutes(ctx);
  oauthRoutes(ctx);

  // 画面の版（index.html の中身のハッシュ。ビルドするたびに変わる）。インストールしたアプリが古い版のまま開いていないかを、画面が確かめる
  let ver: { mtime: number; id: string } | null = null;
  app.get("/api/version", async (c) => {
    const f = Bun.file(`${webRoot}/index.html`);
    const mtime = (await f.exists()) ? f.lastModified : 0;
    if (!ver || ver.mtime !== mtime) ver = { mtime, id: mtime ? Bun.hash(await f.text()).toString(36) : "dev" };
    return c.json({ id: ver.id });
  });

  // キャッシュ: 名前にハッシュが付く /assets/ はずっと、それ以外（index.html・sw.js・manifest・アイコン）は毎回確かめる。
  // index.html を古いまま使い続けると、インストールしたアプリが前の版で開く
  app.use("/*", async (c, next) => {
    await next();
    if (c.req.path.startsWith("/api/")) return;
    c.header("Cache-Control", c.req.path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache");
  });
  app.use("/*", serveStatic({ root: webRoot }));
  app.get("*", serveStatic({ path: `${webRoot}/index.html` }));
  return app;
}
