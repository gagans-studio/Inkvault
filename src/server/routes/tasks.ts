// アプリのタスク（カンバンの /api/tasks とは別）
import { type Context } from "hono";
import { TaskError, type TaskStatus } from "../tasks";
import { LEGACY_DISMISSED, normalizeStatus, statusLabel } from "../task-model";
import type { RouteContext } from "./context";
import { memoIdOf } from "../../shared/memo-ref";
import { isTaskSort, type TaskSort } from "../../shared/task-sort";

export function tasksRoutes({ app, hub, memos, tasks }: RouteContext) {
  // ---- 番号のバッジ（TASK-123）: 状態とリンク ----
  app.get("/api/apptasks-badges", (c) => {
    const ids = (c.req.query("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 100);
    const STATE_TYPE: Record<TaskStatus, string> = { todo: "unstarted", done: "completed" };
    return c.json({
      issues: Object.fromEntries(
        ids.map((id) => {
          const memoId = memoIdOf(id);
          if (memoId !== null) {
            const m = memos?.get(memoId);
            return [id, m ? { id, title: m.title, url: `#/memo/${m.id}`, state: m.archivedAt ? "アーカイブ" : "メモ", stateType: m.archivedAt ? "canceled" : "backlog" } : null];
          }
          const t = tasks?.byRef(id);
          return [id, t ? { id, title: t.title, url: `#/todo/${t.id}`, state: statusLabel(t.status), stateType: STATE_TYPE[t.status] } : null];
        }),
      ),
    });
  });
  // ---- タスク（TASK-173）。カンバンの /api/tasks とは別 ----
  const taskFail = (c: Context, e: unknown) =>
    c.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, e instanceof TaskError ? e.status : 500);
  const taskId = (c: Context) => {
    const id = Number(c.req.param("id"));
    if (!Number.isSafeInteger(id) || id <= 0) throw new TaskError("不正なタスクID", 400);
    return id;
  };
  // 古い端末は dismissed を送ってくる（Done として受ける）
  const statusOf = (v: unknown): TaskStatus | undefined => (v === LEGACY_DISMISSED ? "done" : normalizeStatus(v));
  const dayParam = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  app.get("/api/apptasks", (c) => {
    if (!tasks) return c.json({ ok: false, error: "タスクは使えない" }, 404);
    const status = (c.req.query("status") ?? "").split(",").map(statusOf).filter((s): s is TaskStatus => !!s);
    const doneFrom = Number(c.req.query("doneFrom"));
    const project = c.req.query("project");
    return c.json(tasks.view({ status: status.length ? status : undefined, q: (c.req.query("q") ?? "").slice(0, 200), project: project === undefined ? null : project, tag: c.req.query("tag") || null, projects: c.req.queries("projects"), tags: c.req.queries("tags")?.filter(Boolean), tagMode: c.req.query("tagMode") === "or" ? "or" : "and", sort: isTaskSort(c.req.query("sort")) ? (c.req.query("sort") as TaskSort) : undefined, hideDoneApprovals: c.req.query("approvals") !== "1", dueFrom: dayParam(c.req.query("dueFrom")), dueTo: dayParam(c.req.query("dueTo")), doneFrom: Number.isFinite(doneFrom) && doneFrom > 0 ? doneFrom : undefined }));
  });
  // Chat 画面の一覧（Beeper・メールの連絡。媒体・状態・ネットワーク／アカウントで絞る）
  app.get("/api/chat-threads", (c) => {
    if (!tasks) return c.json({ ok: false, error: "タスクは使えない" }, 404);
    const channel = c.req.query("channel");
    if (channel !== "beeper" && channel !== "mail") return c.json({ ok: false, error: "channel は beeper か mail です" }, 400);
    const st = c.req.query("status");
    const status = st === "done" || st === "all" ? st : "todo";
    return c.json(tasks.chatThreads({ channel, status, network: c.req.query("network") || null, account: c.req.query("account") || null, q: c.req.query("q") ?? "" }));
  });
  app.get("/api/apptasks/:id", (c) => {
    try {
      if (!tasks) throw new TaskError("タスクは使えない", 404);
      const t = tasks.get(taskId(c));
      if (!t) throw new TaskError("このタスクは無い", 404);
      // このタスクに触れているメモ（本文に [[TASK-123]] があるもの）
      const mentions = t.ref && memos ? memos.list({ q: `[[${t.ref}]]`, limit: 50 }).memos : [];
      return c.json({ task: t, events: tasks.events(t.id), links: tasks.links(t.id), memos: mentions });
    } catch (e) {
      return taskFail(c, e);
    }
  });
  app.post("/api/apptasks", async (c) => {
    try {
      if (!tasks) throw new TaskError("タスクは使えない", 404);
      const b = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
      const str = (k: string) => (typeof b[k] === "string" ? (b[k] as string) : undefined);
      const t = tasks.create(
        {
          title: str("title") ?? "",
          body: str("body"),
          project: str("project") ?? null,
          due: str("due") ?? null,
          status: statusOf(b.status),
          parentId: typeof b.parentId === "number" ? b.parentId : null,
          tags: Array.isArray(b.tags) ? (b.tags as unknown[]).filter((x): x is string => typeof x === "string") : undefined,
          aliases: Array.isArray(b.aliases) ? (b.aliases as unknown[]).filter((x): x is string => typeof x === "string") : undefined,
        },
        "app",
      );
      hub.changed();
      return c.json(t);
    } catch (e) {
      return taskFail(c, e);
    }
  });
  app.patch("/api/apptasks/:id", async (c) => {
    try {
      if (!tasks) throw new TaskError("タスクは使えない", 404);
      const b = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
      const str = (k: string) => (typeof b[k] === "string" ? (b[k] as string) : undefined);
      const t = tasks.update(
        taskId(c),
        {
          title: str("title"),
          body: str("body"),
          project: typeof b.project === "string" || b.project === null ? (b.project as string | null) : undefined,
          due: typeof b.due === "string" || b.due === null ? (b.due as string | null) : undefined,
          status: statusOf(b.status),
          tags: Array.isArray(b.tags) ? (b.tags as unknown[]).filter((x): x is string => typeof x === "string") : undefined,
          aliases: Array.isArray(b.aliases) ? (b.aliases as unknown[]).filter((x): x is string => typeof x === "string") : undefined,
          note: str("note"),
          chatRef: typeof b.chatRef === "string" || b.chatRef === null ? (b.chatRef as string | null) : undefined,
          sleepUntil: typeof b.sleepUntil === "string" || b.sleepUntil === null ? (b.sleepUntil as string | null) : undefined,
          baseUpdatedAt: typeof b.baseUpdatedAt === "number" ? b.baseUpdatedAt : undefined,
        },
        "app",
      );
      hub.changed();
      return c.json(t);
    } catch (e) {
      return taskFail(c, e);
    }
  });
  // 開いた（既読にする）
  app.post("/api/apptasks/:id/read", (c) => {
    try {
      if (!tasks) throw new TaskError("タスクは使えない", 404);
      const t = tasks.markRead(taskId(c));
      hub.changed();
      return c.json(t);
    } catch (e) {
      return taskFail(c, e);
    }
  });
  // 返事待ちのミュート（長押しのメニュー）
  app.post("/api/apptasks/:id/reply-mute", async (c) => {
    try {
      if (!tasks) throw new TaskError("タスクは使えない", 404);
      const b = (await c.req.json().catch(() => ({}))) as { muted?: unknown };
      if (typeof b.muted !== "boolean") throw new TaskError("muted は true か false", 400);
      const t = tasks.setReplyMuted(taskId(c), b.muted);
      hub.changed();
      return c.json(t);
    } catch (e) {
      return taskFail(c, e);
    }
  });
  // 消す（長押しのメニュー）。未読のカードも一緒に消える
  app.delete("/api/apptasks/:id", (c) => {
    try {
      if (!tasks) throw new TaskError("タスクは使えない", 404);
      tasks.remove(taskId(c), "app");
      hub.changed();
      return c.json({ ok: true });
    } catch (e) {
      return taskFail(c, e);
    }
  });
  // 親を付ける・外す（parent は番号 TASK-123 か数字、null で外す）
  const findTask = (v: unknown) => {
    if (!tasks) throw new TaskError("タスクは使えない", 404);
    const t = typeof v === "number" ? tasks.get(v) : typeof v === "string" ? (/^\d+$/.test(v) ? tasks.get(Number(v)) : tasks.byRef(v.trim().replace(/^#/, ""))) : null;
    if (!t) throw new TaskError(`タスク ${String(v)} が見つからない`, 404);
    return t;
  };
  app.post("/api/apptasks/:id/parent", async (c) => {
    try {
      const b = await c.req.json<{ parent?: unknown }>().catch(() => ({}) as { parent?: unknown });
      const t = tasks!.setParent(taskId(c), b.parent === null || b.parent === "" ? null : findTask(b.parent).id, "app");
      return c.json({ task: t, links: tasks!.links(t.id), events: tasks!.events(t.id) });
    } catch (e) {
      return taskFail(c, e);
    }
  });
  // つながりを足す・外す（kind: blocks＝このタスクが相手を止めている／blocked_by／related）
  app.post("/api/apptasks/:id/link", async (c) => {
    try {
      const b = await c.req.json<{ other?: unknown; kind?: string; on?: boolean }>().catch(() => ({}) as { other?: unknown; kind?: string; on?: boolean });
      const id = taskId(c);
      const o = findTask(b.other).id;
      if (b.kind === "blocked_by") tasks!.link(o, id, "blocks", b.on !== false, "app");
      else tasks!.link(id, o, b.kind === "blocks" ? "blocks" : "related", b.on !== false, "app");
      return c.json({ links: tasks!.links(id), events: tasks!.events(id) });
    } catch (e) {
      return taskFail(c, e);
    }
  });
  app.post("/api/apptasks/:id/comment", async (c) => {
    try {
      if (!tasks) throw new TaskError("タスクは使えない", 404);
      const b = await c.req.json<{ text?: string }>().catch(() => ({}) as { text?: string });
      const t = tasks.comment(taskId(c), b.text ?? "", "app");
      return c.json({ task: t, events: tasks.events(t.id) });
    } catch (e) {
      return taskFail(c, e);
    }
  });
}
