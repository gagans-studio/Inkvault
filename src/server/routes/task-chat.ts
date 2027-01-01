// タスクごとのエージェントとの会話（画面 ⇄ このサーバー ⇄ Hermes の API サーバー）
import { type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { CHAT_AGENT_RE, FREE_CHAT_ID, splitChatAgent } from "../../shared/task-chat";
import { ChatError } from "../task-chat";
import type { RouteContext } from "./context";

/** タスクに結び付けない会話の入れ物（Hermes のセッションの題に使う） */
const FREE_TASK = { id: FREE_CHAT_ID, ref: null, title: "Agent", body: "", project: null, due: null, status: "todo" };

export function taskChatRoutes({ app, cfg, hub, tasks, chat }: RouteContext) {
  /** 会話できる相手 = 鍵が入っているプロファイル（名前なしの相手が先）。名前は MCP で付けたものがあればそれ */
  const agents = () =>
    (chat?.agentIds() ?? [])
      .filter((id) => CHAT_AGENT_RE.test(id))
      .map((id) => ({ id, name: hub.agents().find((p) => p.id.toLowerCase() === id)?.name ?? cfg.nameOf(id) }));

  const fail = (c: Context, e: unknown) => {
    if (e instanceof ChatError) return c.json({ ok: false, error: e.message }, e.status);
    return c.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
  };
  const target = (c: Context) => {
    if (!chat || !tasks) throw new ChatError("会話は使えません", 503);
    const id = Number(c.req.param("id"));
    if (!Number.isSafeInteger(id) || id < 0) throw new ChatError("不正なタスクID", 400);
    // 0 は、タスクに結び付けない会話（チャットの画面）。タスクの実物は無いので、題だけの仮の入れ物にする
    const task = id === FREE_CHAT_ID ? FREE_TASK : tasks.get(id);
    if (!task) throw new ChatError("タスクが見つかりません", 404);
    // `reki`（最初の会話）か `reki~2`（2つめ以降の会話）
    const sp = splitChatAgent((c.req.param("agent") ?? "").toLowerCase());
    if (!sp || !agents().some((a) => a.id === sp.agent)) throw new ChatError("会話できないエージェントです", 404);
    if (sp.n > chat.sessionCount(task.id, sp.agent)) throw new ChatError("その会話はありません", 404);
    return { task, agent: sp.agent, n: sp.n, chat };
  };

  app.get("/api/task-chat/agents", (c) => c.json({ enabled: !!chat?.enabled, agents: chat?.enabled ? agents() : [] }));

  // 会話（セッション）の数と、新規セッション。`:agent` は相手の名前だけ（`reki`）
  app.get("/api/task-chat/:id/:agent/sessions", (c) => {
    try {
      const { task, agent, chat } = target(c);
      return c.json({ ok: true, count: chat.sessionCount(task.id, agent) });
    } catch (e) {
      return fail(c, e);
    }
  });
  app.post("/api/task-chat/:id/:agent/sessions", (c) => {
    try {
      const { task, agent, chat } = target(c);
      const n = chat.newSession(task.id, agent);
      return c.json({ ok: true, count: n, n });
    } catch (e) {
      return fail(c, e);
    }
  });

  // Inkvault 経由で開いた会話の履歴（タスクの agent 付箋・/agent の画面のすべて）。タスクの題はここで最新のものに置き換える
  app.get("/api/task-chat/history", async (c) => {
    if (!chat?.enabled) return c.json({ ok: true, rows: [], failed: [] });
    try {
      const { rows, failed } = await chat.listSessions();
      return c.json({
        ok: true,
        failed,
        rows: rows.map((r) => {
          const t = r.taskId === FREE_CHAT_ID ? null : tasks?.get(r.taskId);
          return { ...r, title: r.taskId === FREE_CHAT_ID ? "Agent" : t?.title ?? r.title };
        }),
      });
    } catch (e) {
      return fail(c, e);
    }
  });

  // いまエージェントが返事をしているタスク（ホームの「AI working」）
  app.get("/api/task-chat/working", (c) => c.json({ ids: chat?.enabled ? chat.workingTaskIds() : [], waiting: chat?.enabled ? chat.waitingTaskIds() : [] }));

  app.get("/api/task-chat/:id/:agent", async (c) => {
    try {
      const { task, agent, n, chat } = target(c);
      return c.json({ ok: true, ...(await chat.history(task.id, agent, n)) });
    } catch (e) {
      return fail(c, e);
    }
  });

  // 返事の出来事を流す。id に通し番号を付けるので、切れても EventSource が続きから受け直す
  app.get("/api/task-chat/:id/:agent/stream", (c) => {
    let t: ReturnType<typeof target>;
    try {
      t = target(c);
    } catch (e) {
      return fail(c, e);
    }
    const last = Number(c.req.header("Last-Event-ID"));
    const after = Number.isFinite(last) && c.req.header("Last-Event-ID") ? last : Number(c.req.query("after")) || 0;
    const res = streamSSE(c, async (stream) => {
      let alive = true;
      const off = t.chat.subscribe(
        t.task.id,
        t.agent,
        after,
        (ev) => {
          if (alive) void stream.writeSSE({ id: String(ev.seq), event: "chat", data: JSON.stringify(ev) });
        },
        t.n,
      );
      stream.onAbort(() => {
        alive = false;
        off();
      });
      await stream.writeSSE({ event: "ready", data: JSON.stringify({ seq: t.chat.seqOf(t.task.id, t.agent, t.n) }) });
      while (alive) {
        await stream.sleep(20_000);
        if (alive) await stream.writeSSE({ event: "ping", data: "" });
      }
    });
    res.headers.set("Cache-Control", "no-cache, no-transform");
    res.headers.set("X-Accel-Buffering", "no");
    return res;
  });

  app.post("/api/task-chat/:id/:agent/send", async (c) => {
    try {
      const { task, agent, n, chat } = target(c);
      const b = (await c.req.json().catch(() => ({}))) as { text?: unknown; mode?: unknown };
      if (typeof b.text !== "string") throw new ChatError("text が要ります", 400);
      if (b.mode !== undefined && b.mode !== "queue" && b.mode !== "interrupt") throw new ChatError("mode は queue か interrupt です", 400);
      await chat.send({ id: task.id, ref: task.ref, title: task.title, body: task.body, project: task.project, due: task.due, status: task.status }, agent, b.text, b.mode, n);
      if (task.id !== FREE_CHAT_ID) tasks?.markReplied(task.id);
      hub.changed();
      return c.json({ ok: true });
    } catch (e) {
      return fail(c, e);
    }
  });

  app.post("/api/task-chat/:id/:agent/approval", async (c) => {
    try {
      const { task, agent, n, chat } = target(c);
      const b = (await c.req.json().catch(() => ({}))) as { requestId?: unknown; choice?: unknown };
      if (typeof b.requestId !== "string" || typeof b.choice !== "string") throw new ChatError("requestId と choice が要ります", 400);
      await chat.approve(task.id, agent, b.requestId, b.choice, n);
      return c.json({ ok: true });
    } catch (e) {
      return fail(c, e);
    }
  });

  // 預けた順番待ちを取り消す
  app.post("/api/task-chat/:id/:agent/queue/clear", (c) => {
    try {
      const { task, agent, n, chat } = target(c);
      chat.clearQueue(task.id, agent, n);
      return c.json({ ok: true });
    } catch (e) {
      return fail(c, e);
    }
  });

  app.post("/api/task-chat/:id/:agent/stop", async (c) => {
    try {
      const { task, agent, n, chat } = target(c);
      await chat.stop(task.id, agent, n);
      return c.json({ ok: true });
    } catch (e) {
      return fail(c, e);
    }
  });
}
