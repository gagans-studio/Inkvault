// Beeper への返信。読む（チャットの直近のやり取り）と送るの2つだけ。
// 実際に Beeper を動かすのは別のコマンド（deploy/beeper/inkvault-beeper。beeperbroker ユーザーで動き、鍵はそちらにだけある）。
// ここは「どのチャットか」を決めて、そのコマンドを呼ぶだけ。呼び口は画面用ルート（Tailscale の本人確認の内側）だけで、MCP（エージェント）には送る道を作らない。
import { toThread, type ReplyThread } from "../shared/beeper-chat";
import { parseChatRef } from "../shared/chat-ref";
import type { AppTask } from "../shared/types";

export class BeeperError extends Error {
  constructor(
    message: string,
    public status = 502,
  ) {
    super(message);
  }
}

/**
 * タスクの元の ID（source_key）から、返信先の Beeper チャットを決める。
 * `chat_ref`（あとから付けた宛先）があれば、そちらが先。無ければ source が beeper のときだけ、source_key から決める。
 * 見回りが付ける形: `<チャット ID>:<メッセージ ID>`（`beeper:` が前に付くこともある）。
 * 「multi:…」のように複数のチャットにまたがるもの・形が違うものは、返信先が決まらないので null（送る先を推測しない）。
 */
export function beeperChatOf(t: Pick<AppTask, "source" | "sourceKey"> & { chatRef?: string | null }): string | null {
  // あとから付けた宛先（chat_ref）が最優先。元が何でも使える（Beeper の宛先でなければ決まらない＝元の形には戻らない）
  if (t.chatRef) {
    const c = parseChatRef(t.chatRef);
    return c?.kind === "beeper" ? c.chat : null;
  }
  if (t.source !== "beeper" || !t.sourceKey) return null;
  const m = /^(?:beeper:)?(\d{1,9}):\d+$/.exec(t.sourceKey.trim());
  return m ? m[1] : null;
}

/** 未読のあるチャット1つ。last は最新の発言（消された・リアクションを除く）。無ければ null */
export interface UnreadChat {
  /** Beeper の localChatID（数字） */
  chat: string;
  title: string;
  network: string;
  kind: string;
  unread: number;
  muted: boolean;
  archived: boolean;
  readOnly: boolean;
  /** 最後に動いた時刻（ISO 8601） */
  lastActivity: string;
  last: { id: string; sender: string; mine: boolean; text: string; at: string; type: string; attachments: number } | null;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** コマンドの返事を、形の確かめられたものだけにする（読めない行は捨てる） */
export function toUnread(raw: unknown): UnreadChat[] {
  if (!Array.isArray(raw)) return [];
  const out: UnreadChat[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const c = r as Record<string, unknown>;
    const chat = str(c.chat);
    if (!/^\d{1,9}$/.test(chat)) continue;
    const l = c.last && typeof c.last === "object" ? (c.last as Record<string, unknown>) : null;
    out.push({
      chat,
      title: str(c.title),
      network: str(c.network),
      kind: str(c.kind),
      unread: typeof c.unread === "number" ? c.unread : 0,
      muted: c.muted === true,
      archived: c.archived === true,
      readOnly: c.readOnly === true,
      lastActivity: str(c.lastActivity),
      last: l && str(l.id) ? { id: str(l.id), sender: str(l.sender), mine: l.mine === true, text: str(l.text), at: str(l.at), type: str(l.type), attachments: typeof l.attachments === "number" ? l.attachments : 0 } : null,
    });
  }
  return out;
}

/** 返信の文の上限（文字） */
export const MAX_REPLY = 4000;
/** 発言の ID・リアクションのキーの形（コマンド側の検査と同じ。画面から来た値をそのまま渡さない） */
export const MSG_ID_RE = /^[A-Za-z0-9_.:$!-]{1,120}$/;
export const REACT_RE = /^[^\s\u0000-\u001f\u007f-][^\s\u0000-\u001f\u007f]{0,15}$/u;

/** bytes は添付の中身用。無ければ out（文字）から作る */
type RunResult = { code: number; out: string; err: string; bytes?: Uint8Array };
type Run = (args: string[], stdin: string | Uint8Array) => Promise<RunResult>;

async function spawnRun(cmd: string[], args: string[], stdin: string | Uint8Array): Promise<RunResult> {
  const p = Bun.spawn([...cmd, ...args], { stdin: typeof stdin === "string" ? new TextEncoder().encode(stdin) : stdin, stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill(), 120_000);
  try {
    const [bytes, err] = await Promise.all([new Response(p.stdout).bytes(), new Response(p.stderr).text()]);
    // 大きな添付を文字にしない（出力が JSON のときだけ読む。添付は bytes を使う）
    return { code: await p.exited, out: bytes.length <= 2_000_000 ? new TextDecoder().decode(bytes) : "", err, bytes };
  } finally {
    clearTimeout(timer);
  }
}

export interface Media {
  mime: string;
  name: string;
  data: Uint8Array;
}

/** 添付の取り出しのキャッシュ（同じ画像を読み直さない）。件数と合計の大きさで上限 */
const CACHE_MAX_ITEMS = 40;
const CACHE_MAX_BYTES = 64 * 1024 * 1024;
const MAX_MEDIA = 25 * 1024 * 1024;
/** 送る写真の上限（コマンド側と同じ） */
export const MAX_SEND_PHOTO = 10 * 1024 * 1024;

export class BeeperClient {
  /** run はテストで差し替える */
  constructor(
    private cmd: string[],
    private run: Run = (args, stdin) => spawnRun(this.cmd, args, stdin),
  ) {}

  private async call(args: string[], stdin: string | Uint8Array = ""): Promise<unknown> {
    let r;
    try {
      r = await this.run(args, stdin);
    } catch (e) {
      throw new BeeperError(`Beeper のコマンドを動かせない: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (r.code !== 0) throw new BeeperError(`Beeper: ${(r.err || r.out).trim().slice(-400) || `終了コード ${r.code}`}`);
    try {
      return JSON.parse(r.out);
    } catch {
      throw new BeeperError("Beeper の返事が読めない");
    }
  }

  /** チャットの直近のやり取り（古い順）。本文は平文に整えて返す */
  async messages(chat: string, limit = 30): Promise<ReplyThread> {
    return toThread((await this.call(["messages", chat, String(Math.min(Math.max(limit, 1), 100))])) as object);
  }

  /** 未読のあるチャットと、その最新の発言（読み取りだけ）。since より前に動いたチャットは、コマンドが発言を読まずに飛ばす */
  async unread(limit = 30, since?: Date): Promise<UnreadChat[]> {
    const args = ["unread", String(Math.min(Math.max(Math.trunc(limit) || 1, 1), 50))];
    if (since) args.push(since.toISOString());
    const v = (await this.call(args)) as { chats?: unknown };
    return toUnread(v?.chats);
  }

  private mediaCache = new Map<string, Media>();
  private mediaFlight = new Map<string, Promise<Media>>();

  /** 添付の中身。chat は beeperChatOf で決めたもの。msgId・idx は形を確かめてから渡す（コマンド側でもチャットの発言から引き直す） */
  async media(chat: string, msgId: string, idx: number): Promise<Media> {
    if (!/^[A-Za-z0-9_.:$!-]{1,120}$/.test(msgId) || !Number.isInteger(idx) || idx < 0 || idx > 999) throw new BeeperError("添付の指定が不正", 400);
    const key = `${chat}\0${msgId}\0${idx}`;
    const hit = this.mediaCache.get(key);
    if (hit) {
      this.mediaCache.delete(key);
      this.mediaCache.set(key, hit); // 新しいほうへ
      return hit;
    }
    const going = this.mediaFlight.get(key);
    if (going) return going;
    const p = (async () => {
      let r: RunResult;
      try {
        r = await this.run(["media", chat, msgId, String(idx)], "");
      } catch (e) {
        throw new BeeperError(`Beeper のコマンドを動かせない: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (r.code !== 0) throw new BeeperError(`Beeper: ${(r.err || r.out).trim().slice(-300) || `終了コード ${r.code}`}`);
      const buf = r.bytes ?? new TextEncoder().encode(r.out);
      const nl = buf.indexOf(10);
      if (nl < 1 || nl > 4096) throw new BeeperError("添付の返事が読めない");
      let head: { mime?: unknown; name?: unknown };
      try {
        head = JSON.parse(new TextDecoder().decode(buf.subarray(0, nl)));
      } catch {
        throw new BeeperError("添付の返事が読めない");
      }
      const data = buf.slice(nl + 1);
      if (data.length === 0) throw new BeeperError("添付が空");
      if (data.length > MAX_MEDIA) throw new BeeperError("添付が大きすぎる", 413);
      const m: Media = { mime: typeof head.mime === "string" ? head.mime : "", name: typeof head.name === "string" ? head.name : "", data };
      this.mediaCache.set(key, m);
      let total = 0;
      for (const v of this.mediaCache.values()) total += v.data.length;
      for (const k of this.mediaCache.keys()) {
        if (this.mediaCache.size <= CACHE_MAX_ITEMS && total <= CACHE_MAX_BYTES) break;
        total -= this.mediaCache.get(k)!.data.length;
        this.mediaCache.delete(k);
      }
      return m;
    })();
    this.mediaFlight.set(key, p);
    try {
      return await p;
    } finally {
      this.mediaFlight.delete(key);
    }
  }

  /** 発言にリアクション（絵文字）を付ける／外す。形の検査はコマンド側（宛先の実在・読み取り専用も） */
  async react(chat: string, msgId: string, emoji: string, on: boolean): Promise<void> {
    if (!MSG_ID_RE.test(msgId) || msgId.startsWith("-")) throw new BeeperError("発言の ID の形が違う", 400);
    if (!REACT_RE.test(emoji)) throw new BeeperError("リアクションの形が違う", 400);
    await this.call([on ? "react" : "unreact", chat, msgId, emoji]);
  }

  /** 写真を送る（文は添える）。標準入力は「1行目に JSON、改行のあと写真の中身」。種類・大きさ・宛先の検査はコマンド側でもする */
  async sendPhoto(chat: string, name: string, data: Uint8Array, caption: string, replyTo?: string | null): Promise<{ chat: string; title: string }> {
    if (!data.length) throw new BeeperError("写真の中身が空", 400);
    if (data.length > MAX_SEND_PHOTO) throw new BeeperError("写真が大きすぎる（10MB まで）", 400);
    const cap = caption.replace(/\r\n/g, "\n").trim();
    if (cap.length > MAX_REPLY) throw new BeeperError(`添える文は ${MAX_REPLY} 字まで`, 400);
    if (replyTo && (!MSG_ID_RE.test(replyTo) || replyTo.startsWith("-"))) throw new BeeperError("返信先の発言の ID の形が違う", 400);
    const head = new TextEncoder().encode(`${JSON.stringify({ name: name.slice(0, 100), caption: cap })}\n`);
    const input = new Uint8Array(head.length + data.length);
    input.set(head);
    input.set(data, head.length);
    const v = (await this.call(replyTo ? ["sendfile", chat, "--reply-to", replyTo] : ["sendfile", chat], input)) as { chat?: string; title?: string };
    return { chat: v.chat ?? chat, title: v.title ?? "" };
  }

  /** テキストを送る。送った先のチャット名などは、コマンドが返す */
  async send(chat: string, text: string, replyTo?: string | null): Promise<{ chat: string; title: string }> {
    const t = text.replace(/\r\n/g, "\n").trim();
    if (!t) throw new BeeperError("返信の文が空", 400);
    if (t.length > MAX_REPLY) throw new BeeperError(`返信は ${MAX_REPLY} 字まで`, 400);
    if (replyTo && (!MSG_ID_RE.test(replyTo) || replyTo.startsWith("-"))) throw new BeeperError("返信先の発言の ID の形が違う", 400);
    const v = (await this.call(replyTo ? ["send", chat, "--reply-to", replyTo] : ["send", chat], t)) as { chat?: string; title?: string };
    return { chat: v.chat ?? chat, title: v.title ?? "" };
  }
}
