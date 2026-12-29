// メールへの返信。読む（元のメール1通）と送るの2つだけ。
// 実際にメールを動かすのは別のコマンド（deploy/mail/inkvault-mail。mailbroker ユーザーで動き、鍵はそちらにだけある）。
// ここは「どのアカウントの、どのメールか」を決めて、そのコマンドを呼ぶだけ。呼び口は画面用ルート（Tailscale の本人確認の内側）だけで、
// MCP（エージェント）には送る道を作らない。返信は、メールを受け取ったアカウントから出る（宛先は元の差出人だけ）。
import { plainText, type ReplyThread } from "../shared/beeper-chat";
import { parseChatRef } from "../shared/chat-ref";
import type { AppTask } from "../shared/types";

export class MailError extends Error {
  constructor(
    message: string,
    public status = 502,
  ) {
    super(message);
  }
}

/**
 * タスクの元の ID（source_key）から、返信するメールを決める。
 * 返信できる形: `<アカウント名>:<メールの番号>`（`mail:` が前に付くこともある。例 `personal:11045`）。
 * Gmail のスレッド ID だけのもの（旧来の形）は、どのアカウントのどのメールか分からないので null（送る先を推測しない）。
 */
export function mailTargetOf(t: Pick<AppTask, "source" | "sourceKey"> & { chatRef?: string | null }): { account: string; id: string } | null {
  // あとから付けた宛先（chat_ref）が最優先
  if (t.chatRef) {
    const c = parseChatRef(t.chatRef);
    return c?.kind === "mail" ? { account: c.account, id: c.id } : null;
  }
  if (t.source !== "mail" || !t.sourceKey) return null;
  const m = /^(?:mail:)?([a-z][a-z0-9_-]{0,31}):(\d{1,12})$/.exec(t.sourceKey.trim());
  return m ? { account: m[1], id: m[2] } : null;
}

export interface UnreadMail {
  account: string;
  id: string;
  subject: string;
  from: string;
  fromName: string;
  date: string;
  flags: string[];
}

/** 返信の文の上限（文字。コマンド側と同じ） */
export const MAX_MAIL_REPLY = 20000;

type RunResult = { code: number; out: string; err: string };
type Run = (args: string[], stdin: string) => Promise<RunResult>;

async function spawnRun(cmd: string[], args: string[], stdin: string): Promise<RunResult> {
  const p = Bun.spawn([...cmd, ...args], { stdin: new TextEncoder().encode(stdin), stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill(), 120_000);
  try {
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { code: await p.exited, out, err };
  } finally {
    clearTimeout(timer);
  }
}

export class MailClient {
  /** run はテストで差し替える */
  constructor(
    private cmd: string[],
    private run: Run = (args, stdin) => spawnRun(this.cmd, args, stdin),
  ) {}

  private async call(args: string[], stdin = ""): Promise<Record<string, unknown>> {
    let r;
    try {
      r = await this.run(args, stdin);
    } catch (e) {
      throw new MailError(`メールのコマンドを動かせない: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (r.code !== 0) throw new MailError(`メール: ${(r.err || r.out).trim().slice(-400) || `終了コード ${r.code}`}`);
    try {
      const v = JSON.parse(r.out) as unknown;
      if (v && typeof v === "object") return v as Record<string, unknown>;
    } catch {
      // 下で止める
    }
    throw new MailError("メールの返事が読めない");
  }

  /** 元のメール1通を、返信欄に出す形（やり取りの1通）にして返す */
  async thread(t: { account: string; id: string }): Promise<ReplyThread & { from: string; to: string }> {
    const v = await this.call(["show", t.account, t.id]);
    const s = (k: string) => (typeof v[k] === "string" ? (v[k] as string) : "");
    const at = Date.parse(s("date"));
    return {
      title: s("subject"),
      network: "メール",
      kind: "single",
      from: s("from"),
      to: s("to"),
      messages: [
        {
          id: t.id,
          sender: s("from"),
          mine: false,
          text: plainText(s("text")),
          at: Number.isNaN(at) ? "" : new Date(at).toISOString(),
          type: "TEXT",
          replyTo: null,
          reactions: [],
          attachments: [],
        },
      ],
    };
  }

  /** 受信箱の未読（読み取りだけ。既読にしない）。since より前のものは出さない */
  async unread(account: string, limit = 30, since?: Date): Promise<UnreadMail[]> {
    const v = await this.call(["unread", account, String(limit), ...(since ? [since.toISOString().replace(/\.\d{3}Z$/, "Z")] : [])]);
    const rows = Array.isArray(v.mails) ? (v.mails as Record<string, unknown>[]) : [];
    const s = (m: Record<string, unknown>, k: string) => (typeof m[k] === "string" ? (m[k] as string) : "");
    return rows
      .filter((m) => /^\d{1,12}$/.test(s(m, "id")))
      .map((m) => ({ account, id: s(m, "id"), subject: s(m, "subject"), from: s(m, "from"), fromName: s(m, "fromName"), date: s(m, "date"), flags: Array.isArray(m.flags) ? (m.flags as unknown[]).map(String) : [] }));
  }

  /** 返信を送る。受け取ったアカウントから、元の差出人へ */
  async send(t: { account: string; id: string }, text: string): Promise<{ from: string }> {
    const body = text.replace(/\r\n/g, "\n").trim();
    if (!body) throw new MailError("返信の文が空", 400);
    if (body.length > MAX_MAIL_REPLY) throw new MailError(`返信は ${MAX_MAIL_REPLY} 字まで`, 400);
    const v = await this.call(["send", t.account, t.id], body);
    return { from: typeof v.from === "string" ? v.from : "" };
  }
}
