// タスクの chat カード（新しい連絡への返信）。画面用ルート＝Tailscale の本人確認の内側だけ。
// 送る道はここにしかない。MCP（エージェント）が使えるのは「下書きを入れる」まで（agent-ops.ts の task.reply_draft）。
// VPS の中から来たもの（エージェントなど）は、入口の本人確認（auth.ts）で 403 になるので、ここへは届かない。
import { BeeperError, MAX_REPLY, beeperChatOf } from "../beeper";
import { TaskError } from "../tasks";
import type { RouteContext } from "./context";

/** 1分に送れる数（押し間違い・暴走の歯止め） */
const SEND_PER_MIN = 10;

export function beeperRoutes({ app, hub, tasks, beeper, replies }: RouteContext) {
  const sent: number[] = [];
  const target = (id: number) => {
    if (!tasks) throw new TaskError("タスクは使えない", 404);
    const t = tasks.get(id);
    if (!t) throw new TaskError("このタスクは無い", 404);
    return { task: t, chat: beeperChatOf(t) };
  };
  const idOf = (v: string) => {
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n <= 0) throw new TaskError("不正なタスクID", 400);
    return n;
  };
  const fail = (e: unknown) => {
    const status = e instanceof TaskError || e instanceof BeeperError ? e.status : 500;
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status });
  };

  // 返信欄の中身: 返信先・直近のやり取り・下書き
  app.get("/api/apptasks/:id/reply", async (c) => {
    try {
      const { task, chat } = target(idOf(c.req.param("id")));
      const draft = replies?.get(task.id) ?? null;
      if (!chat) return c.json({ enabled: false, reason: task.source === "beeper" ? "返信先のチャットを、元の ID から決められない" : "Beeper のタスクではない", chat: null, messages: [], draft });
      if (!beeper) return c.json({ enabled: false, reason: "サーバーで Beeper の返信が設定されていない（INKVAULT_BEEPER_CMD）", chat, messages: [], draft });
      try {
        const th = await beeper.messages(chat, 30);
        return c.json({ enabled: true, chat, ...th, draft });
      } catch (e) {
        // やり取りが読めなくても、下書きと送信は使える
        return c.json({ enabled: true, chat, title: "", network: "", kind: "", messages: [], error: e instanceof Error ? e.message : String(e), draft });
      }
    } catch (e) {
      return fail(e);
    }
  });

  // 入力欄の書きかけを預ける（エージェントの案を上書きするのは、オーナーが書き換えたとき）
  app.put("/api/apptasks/:id/reply-draft", async (c) => {
    try {
      const { task, chat } = target(idOf(c.req.param("id")));
      if (!chat || !replies) throw new TaskError("このタスクには返信欄が無い", 404);
      const b = await c.req.json<{ text?: unknown }>().catch(() => ({}) as { text?: unknown });
      const draft = replies.set(task.id, typeof b.text === "string" ? b.text : "", "app");
      return c.json({ ok: true, draft });
    } catch (e) {
      return fail(e);
    }
  });

  // 送る。画面で押した文を、そのまま送る（保存してある下書きではなく、押した端末が持っている文）
  app.post("/api/apptasks/:id/reply", async (c) => {
    try {
      const { task, chat } = target(idOf(c.req.param("id")));
      if (!chat || !beeper) throw new TaskError("このタスクからは返信できない", 404);
      const b = await c.req.json<{ text?: unknown; done?: unknown }>().catch(() => ({}) as { text?: unknown; done?: unknown });
      const text = typeof b.text === "string" ? b.text.replace(/\r\n/g, "\n").trim() : "";
      if (!text) throw new TaskError("返信の文が空", 400);
      if (text.length > MAX_REPLY) throw new TaskError(`返信は ${MAX_REPLY} 字まで`, 400);
      const now = Date.now();
      while (sent.length && now - sent[0] > 60_000) sent.shift();
      if (sent.length >= SEND_PER_MIN) throw new BeeperError("短い間に送りすぎ。少し待ってください", 429);
      sent.push(now);
      const r = await beeper.send(chat, text);
      // 送れたら、記録に残して下書きを片づける（記録は消せない）
      replies?.clear(task.id);
      tasks!.comment(task.id, `Beeper に返信を送った${r.title ? `（${r.title}）` : ""}:\n${text}`, "app");
      if (b.done === true && task.status !== "done") tasks!.update(task.id, { status: "done" }, "app");
      hub.changed();
      return c.json({ ok: true, task: tasks!.get(task.id), events: tasks!.events(task.id) });
    } catch (e) {
      return fail(e);
    }
  });
}
