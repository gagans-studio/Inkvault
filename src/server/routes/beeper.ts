// タスクの chat カード（新しい連絡への返信）。画面用ルート＝Tailscale の本人確認の内側だけ。
// 送る道はここにしかない。MCP（エージェント）が使えるのは「下書きを入れる」まで（agent-ops.ts の task.reply_draft）。
// VPS の中から来たもの（エージェントなど）は、入口の本人確認（auth.ts）で 403 になるので、ここへは届かない。
import { BeeperError, MAX_REPLY, MAX_SEND_PHOTO, beeperChatOf } from "../beeper";
import { MAX_MAIL_PHOTOS, MAX_MAIL_REPLY, MailError, mailTargetOf } from "../mail";
import { safeMedia, parseRange, sniff } from "../media";
import { TaskError } from "../tasks";
import type { RouteContext } from "./context";

/** 1分に送れる数（押し間違い・暴走の歯止め） */
const SEND_PER_MIN = 10;
/** 1分に付けられるリアクションの数 */
const REACT_PER_MIN = 30;
/** Uint8Array をそのまま返す（型の都合の変換のみ。コピーしない） */
const body = (u: Uint8Array) => u as unknown as BodyInit;

export function beeperRoutes({ app, hub, tasks, beeper, mail, replies, attachments }: RouteContext) {
  const sent: number[] = [];
  const target = (id: number) => {
    if (!tasks) throw new TaskError("タスクは使えない", 404);
    const t = tasks.get(id);
    if (!t) throw new TaskError("このタスクは無い", 404);
    return { task: t, chat: beeperChatOf(t), mailTo: mailTargetOf(t) };
  };
  const idOf = (v: string) => {
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n <= 0) throw new TaskError("不正なタスクID", 400);
    return n;
  };
  const fail = (e: unknown) => {
    const status = e instanceof TaskError || e instanceof BeeperError || e instanceof MailError ? e.status : 500;
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status });
  };

  // 返信欄の中身: 返信先・直近のやり取り・下書き
  app.get("/api/apptasks/:id/reply", async (c) => {
    try {
      const { task, chat, mailTo } = target(idOf(c.req.param("id")));
      const draft = replies?.get(task.id) ?? null;
      // あとから付けた宛先（chat_ref）があればそれ。無ければ元（source）で決める
      if (mailTo || (!task.chatRef && task.source === "mail")) {
        if (!mailTo) return c.json({ enabled: false, reason: "返信するメールを、元の ID から決められない（<アカウント名>:<メールの番号> の形のものだけ返信できます）", chat: null, messages: [], draft });
        if (!mail) return c.json({ enabled: false, reason: "サーバーでメールの返信が設定されていない（INKVAULT_MAIL_CMD）", chat: null, messages: [], draft });
        const key = `${mailTo.account}:${mailTo.id}`;
        try {
          const th = await mail.thread(mailTo);
          return c.json({ enabled: true, chat: key, ...th, network: `メール（${mailTo.account}）`, draft });
        } catch (e) {
          return c.json({ enabled: true, chat: key, title: "", network: `メール（${mailTo.account}）`, kind: "single", messages: [], error: e instanceof Error ? e.message : String(e), draft });
        }
      }
      if (!chat) return c.json({ enabled: false, reason: task.chatRef ? "chat の宛先を決められない（付け直してください）" : task.source === "beeper" ? "返信先のチャットを、元の ID から決められない" : "返信先が付いていない（meta の chat から付けられます）", chat: null, messages: [], draft });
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

  // chat カードに付けるチャットの候補（読み取りだけ）。いまは Beeper の未読のあるチャット。
  // 候補に無いチャット・メールは、画面で宛先（`120` や `personal:11045`）を直接入れて付ける
  app.get("/api/chat-candidates", async (c) => {
    if (!beeper) return c.json({ enabled: false, reason: "サーバーで Beeper が設定されていない（INKVAULT_BEEPER_CMD）", chats: [] });
    try {
      const list = await beeper.unread(30);
      const chats = list
        .filter((x) => !x.archived)
        .sort((a, b) => b.lastActivity.localeCompare(a.lastActivity))
        .map((x) => ({ ref: x.last ? `beeper:${x.chat}:${x.last.id}` : `beeper:${x.chat}`, chat: x.chat, title: x.title, network: x.network, unread: x.unread, muted: x.muted, readOnly: x.readOnly, lastText: x.last?.text.slice(0, 80) ?? "", lastActivity: x.lastActivity }));
      return c.json({ enabled: true, chats });
    } catch (e) {
      return c.json({ enabled: true, chats: [], error: e instanceof Error ? e.message : String(e) });
    }
  });

  // 添付（画像・動画・音声・ファイル）の中身。画面の <img> などが読む。同じものは端末側にも残す
  app.get("/api/apptasks/:id/media/:msgId/:idx", async (c) => {
    try {
      const { chat } = target(idOf(c.req.param("id")));
      if (!chat || !beeper) throw new TaskError("このタスクには添付が無い", 404);
      const idx = Number(c.req.param("idx"));
      const m = await beeper.media(chat, c.req.param("msgId"), idx);
      const s = safeMedia(m.data, m.mime, m.name);
      const total = m.data.length;
      const h: Record<string, string> = {
        "Content-Type": s.mime,
        "Content-Disposition": s.disposition,
        "X-Content-Type-Options": "nosniff",
        // 添付の中のスクリプトを動かさない
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cache-Control": "private, max-age=86400, immutable",
        "Accept-Ranges": "bytes",
      };
      const rg = parseRange(c.req.header("range"), total);
      if (rg === "bad") return new Response(null, { status: 416, headers: { ...h, "Content-Range": `bytes */${total}` } });
      if (rg) return new Response(body(m.data.subarray(rg.start, rg.end + 1)), { status: 206, headers: { ...h, "Content-Range": `bytes ${rg.start}-${rg.end}/${total}`, "Content-Length": String(rg.end - rg.start + 1) } });
      return new Response(body(m.data), { headers: { ...h, "Content-Length": String(total) } });
    } catch (e) {
      return fail(e);
    }
  });

  // 発言にリアクション（絵文字）を付ける／外す。押した画面から、押した絵文字だけを送る
  const reacted: number[] = [];
  app.post("/api/apptasks/:id/react", async (c) => {
    try {
      const { task, chat } = target(idOf(c.req.param("id")));
      if (!chat || !beeper) throw new TaskError("このタスクからはリアクションできない", 404);
      const b = await c.req.json<{ msgId?: unknown; emoji?: unknown; on?: unknown; done?: unknown }>().catch(() => ({}) as { msgId?: unknown; emoji?: unknown; on?: unknown; done?: unknown });
      if (typeof b.msgId !== "string" || typeof b.emoji !== "string" || typeof b.on !== "boolean") throw new TaskError("msgId・emoji・on が要る", 400);
      const now = Date.now();
      while (reacted.length && now - reacted[0] > 60_000) reacted.shift();
      if (reacted.length >= REACT_PER_MIN) throw new BeeperError("短い間に押しすぎ。少し待ってください", 429);
      reacted.push(now);
      await beeper.react(chat, b.msgId, b.emoji, b.on);
      // 「送ったら完了」が入っているときは、リアクションも返事とみなして完了にする（付けるときだけ。外すときは動かさない）
      if (b.done === true && b.on && task.status !== "done") {
        tasks!.comment(task.id, `Beeper でリアクション ${b.emoji} を付けた`, "app");
        tasks!.update(task.id, { status: "done" }, "app");
        hub.changed();
      }
      return c.json({ ok: true });
    } catch (e) {
      return fail(e);
    }
  });

  // 入力欄の書きかけを預ける（エージェントの案を上書きするのは、オーナーが書き換えたとき）
  app.put("/api/apptasks/:id/reply-draft", async (c) => {
    try {
      const { task, chat, mailTo } = target(idOf(c.req.param("id")));
      if (!(chat || mailTo) || !replies) throw new TaskError("このタスクには返信欄が無い", 404);
      const b = await c.req.json<{ text?: unknown }>().catch(() => ({}) as { text?: unknown });
      const draft = replies.set(task.id, typeof b.text === "string" ? b.text : "", "app");
      return c.json({ ok: true, draft });
    } catch (e) {
      return fail(e);
    }
  });

  // 写真を送る（Beeper のチャットだけ。メールは未対応）。本文が写真そのもの。?replyTo=&caption=&name=
  app.post("/api/apptasks/:id/reply-photo", async (c) => {
    try {
      const { task, chat, mailTo } = target(idOf(c.req.param("id")));
      if (mailTo) throw new TaskError("メールには、まだ写真を付けられません", 400);
      if (!chat || !beeper) throw new TaskError("このタスクからは返信できない", 404);
      const len = Number(c.req.header("content-length") ?? "0");
      if (len > MAX_SEND_PHOTO + 1024) throw new BeeperError("写真が大きすぎる（10MB まで）", 413);
      const data = new Uint8Array(await c.req.arrayBuffer());
      const mime = sniff(data);
      if (!mime || !/^image\/(jpeg|png|gif|webp)$/.test(mime)) throw new BeeperError("写真（JPEG・PNG・GIF・WebP）だけ送れます", 415);
      const now = Date.now();
      while (sent.length && now - sent[0] > 60_000) sent.shift();
      if (sent.length >= SEND_PER_MIN) throw new BeeperError("短い間に送りすぎ。少し待ってください", 429);
      sent.push(now);
      const caption = c.req.query("caption") ?? "";
      const replyTo = c.req.query("replyTo") || null;
      const r = await beeper.sendPhoto(chat, c.req.query("name") ?? "photo", data, caption, replyTo);
      replies?.clear(task.id);
      tasks!.comment(task.id, `Beeper に写真を送った${r.title ? `（${r.title}）` : ""}${caption.trim() ? `:\n${caption.trim()}` : ""}`, "app");
      tasks!.markReplied(task.id);
      hub.changed();
      return c.json({ ok: true, task: tasks!.get(task.id), events: tasks!.events(task.id) });
    } catch (e) {
      return fail(e);
    }
  });

  // 送る。画面で押した文を、そのまま送る（保存してある下書きではなく、押した端末が持っている文）
  app.post("/api/apptasks/:id/reply", async (c) => {
    try {
      const { task, chat, mailTo } = target(idOf(c.req.param("id")));
      if (mailTo && !mail) throw new TaskError("このタスクからは返信できない", 404);
      if (!mailTo && (!chat || !beeper)) throw new TaskError("このタスクからは返信できない", 404);
      const b = await c.req.json<{ text?: unknown; done?: unknown; replyTo?: unknown; photos?: unknown }>().catch(() => ({}) as { text?: unknown; done?: unknown; replyTo?: unknown; photos?: unknown });
      const text = typeof b.text === "string" ? b.text.replace(/\r\n/g, "\n").trim() : "";
      if (!text) throw new TaskError("返信の文が空", 400);
      const max = mailTo ? MAX_MAIL_REPLY : MAX_REPLY;
      if (text.length > max) throw new TaskError(`返信は ${max} 字まで`, 400);
      const now = Date.now();
      while (sent.length && now - sent[0] > 60_000) sent.shift();
      if (sent.length >= SEND_PER_MIN) throw new BeeperError("短い間に送りすぎ。少し待ってください", 429);
      sent.push(now);
      if (b.replyTo !== undefined && b.replyTo !== null && typeof b.replyTo !== "string") throw new TaskError("replyTo の形が違う", 400);
      let note: string;
      if (mailTo) {
        // 付ける写真（入れておいた写真の id）。メールだけ。無い・読めない写真は断る（黙って落とさない）
        const ids = b.photos === undefined ? [] : Array.isArray(b.photos) ? b.photos : null;
        if (!ids || ids.length > MAX_MAIL_PHOTOS || ids.some((x) => typeof x !== "string" || !/^[0-9a-f]{24}$/.test(x))) throw new TaskError(`写真の指定が違う（${MAX_MAIL_PHOTOS} 枚まで）`, 400);
        const photos: { name: string; data: Uint8Array }[] = [];
        for (const pid of ids as string[]) {
          const p = await attachments?.read(pid);
          if (!p || p.meta.kind !== "mail") throw new TaskError("付けた写真が見つからない（入れ直してください）", 400);
          photos.push({ name: p.meta.name, data: p.data });
        }
        const r = await mail!.send(mailTo, text, photos);
        note = `メールに返信を送った（${r.from || mailTo.account} から${photos.length ? `・写真 ${photos.length} 枚付き` : ""}）:\n${text}`;
      } else {
        if (Array.isArray(b.photos) && b.photos.length) throw new TaskError("Beeper への写真は、写真ボタンで直接送ってください", 400);
        const r = await beeper!.send(chat!, text, b.replyTo || null);
        note = `Beeper に返信を送った${r.title ? `（${r.title}）` : ""}:\n${text}`;
      }
      // 送れたら、記録に残して下書きを片づける（記録は消せない）
      replies?.clear(task.id);
      tasks!.comment(task.id, note, "app");
      tasks!.markReplied(task.id);
      if (b.done === true && task.status !== "done") tasks!.update(task.id, { status: "done" }, "app");
      hub.changed();
      return c.json({ ok: true, task: tasks!.get(task.id), events: tasks!.events(task.id) });
    } catch (e) {
      return fail(e);
    }
  });
}
