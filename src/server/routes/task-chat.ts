// タスクごとのエージェントとの会話（画面 ⇄ このサーバー ⇄ Hermes の API サーバー）
import { type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { CHAT_AGENT_RE } from "../../shared/task-chat";
import { ChatError } from "../task-chat";
import type { RouteContext } from "./context";

export function taskChatRoutes({ app, cfg, hub, tasks, chat }: RouteContext) {
  /** 会話できる相手: MCP でつながっているもの＋設定で足したもの＋名前なしで呼ぶ相手 */
  const agents = () => {
    const seen = new Set<string>();
    const out: { id: string; name: string }[] = [];
    const add = (id: string, name: string) => {
      const k = id.toLowerCase();
      if (!CHAT_AGENT_RE.test(k) || seen.has(k)) return;
      seen.add(k);
      out.push({ id: k, name });
    };
    add(cfg.hermesDefaultAgent, cfg.nameOf(cfg.hermesDefaultAgent));
    for (const p of hub.agents()) add(p.id, p.name);
    for (const id of cfg.chatAgents) add(id, cfg.nameOf(id));
    return out;
  };

  const fail = (c: Context, e: unknown) => {
    if (e instanceof ChatError) return c.json({ ok: false, error: e.message }, e.status);
    return c.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
  };
  const target = (c: Context) => {
    if (!chat || !tasks) throw new ChatError("会話は使えません", 503);
    const id = Number(c.req.param("id"));
    if (!Number.isSafeInteger(id) || id <= 0) throw new ChatError("不正なタスクID", 400);
    const task = tasks.get(id);
    if (!task) throw new ChatError("タスクが見つかりません", 404);
    const agent = (c.req.param("agent") ?? "").toLowerCase();
    if (!agents().some((a) => a.id === agent)) throw new ChatError("会話できないエージェントです", 404);
    return { task, agent, chat };
  };

  app.get("/api/task-chat/agents", (c) => c.json({ enabled: !!chat?.enabled, agents: chat?.enabled ? agents() : [] }));

  app.get("/api/task-chat/:id/:agent", async (c) => {
    try {
      const { task, agent, chat } = target(c);
      return c.json({ ok: true, ...(await chat.history(task.id, agent)) });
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
      const off = t.chat.subscribe(t.task.id, t.agent, after, (ev) => {
        if (alive) void stream.writeSSE({ id: String(ev.seq), event: "chat", data: JSON.stringify(ev) });
      });
      stream.onAbort(() => {
        alive = false;
        off();
      });
      await stream.writeSSE({ event: "ready", data: "" });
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
      const { task, agent, chat } = target(c);
      const b = (await c.req.json().catch(() => ({}))) as { text?: unknown };
      if (typeof b.text !== "string") throw new ChatError("text が要ります", 400);
      await chat.send({ id: task.id, ref: task.ref, title: task.title, body: task.body, project: task.project, due: task.due, status: task.status }, agent, b.text);
      return c.json({ ok: true });
    } catch (e) {
      return fail(c, e);
    }
  });

  app.post("/api/task-chat/:id/:agent/approval", async (c) => {
    try {
      const { task, agent, chat } = target(c);
      const b = (await c.req.json().catch(() => ({}))) as { requestId?: unknown; choice?: unknown };
      if (typeof b.requestId !== "string" || typeof b.choice !== "string") throw new ChatError("requestId と choice が要ります", 400);
      await chat.approve(task.id, agent, b.requestId, b.choice);
      return c.json({ ok: true });
    } catch (e) {
      return fail(c, e);
    }
  });

  app.post("/api/task-chat/:id/:agent/stop", async (c) => {
    try {
      const { task, agent, chat } = target(c);
      await chat.stop(task.id, agent);
      return c.json({ ok: true });
    } catch (e) {
      return fail(c, e);
    }
  });
}
