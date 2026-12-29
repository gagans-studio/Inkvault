// Beeper への返信。読む（チャットの直近のやり取り）と送るの2つだけ。
// 実際に Beeper を動かすのは別のコマンド（deploy/beeper/inkvault-beeper。beeperbroker ユーザーで動き、鍵はそちらにだけある）。
// ここは「どのチャットか」を決めて、そのコマンドを呼ぶだけ。呼び口は画面用ルート（Tailscale の本人確認の内側）だけで、MCP（エージェント）には送る道を作らない。
import type { AppTask } from "../shared/types";

export interface BeeperMessage {
  id: string;
  sender: string;
  /** オーナー自身が送ったもの */
  mine: boolean;
  text: string;
  /** ISO 8601 */
  at: string;
  type: string;
}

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
 * 見回りが付ける形: `<チャット ID>:<メッセージ ID>`（`beeper:` が前に付くこともある）。
 * 「multi:…」のように複数のチャットにまたがるもの・形が違うものは、返信先が決まらないので null（送る先を推測しない）。
 */
export function beeperChatOf(t: Pick<AppTask, "source" | "sourceKey">): string | null {
  if (t.source !== "beeper" || !t.sourceKey) return null;
  const m = /^(?:beeper:)?(\d{1,9}):\d+$/.exec(t.sourceKey.trim());
  return m ? m[1] : null;
}

/** 返信の文の上限（文字） */
export const MAX_REPLY = 4000;

type Run = (args: string[], stdin: string) => Promise<{ code: number; out: string; err: string }>;

async function spawnRun(cmd: string[], args: string[], stdin: string): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn([...cmd, ...args], { stdin: new TextEncoder().encode(stdin), stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill(), 90_000);
  try {
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { code: await p.exited, out, err };
  } finally {
    clearTimeout(timer);
  }
}

export class BeeperClient {
  /** run はテストで差し替える */
  constructor(
    private cmd: string[],
    private run: Run = (args, stdin) => spawnRun(this.cmd, args, stdin),
  ) {}

  private async call(args: string[], stdin = ""): Promise<unknown> {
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

  /** チャットの直近のやり取り（古い順） */
  async messages(chat: string, limit = 30): Promise<BeeperMessage[]> {
    const v = (await this.call(["messages", chat, String(Math.min(Math.max(limit, 1), 100))])) as { messages?: BeeperMessage[] };
    return Array.isArray(v.messages) ? v.messages : [];
  }

  /** テキストを送る。送った先のチャット名などは、コマンドが返す */
  async send(chat: string, text: string): Promise<{ chat: string; title: string }> {
    const t = text.replace(/\r\n/g, "\n").trim();
    if (!t) throw new BeeperError("返信の文が空", 400);
    if (t.length > MAX_REPLY) throw new BeeperError(`返信は ${MAX_REPLY} 字まで`, 400);
    const v = (await this.call(["send", chat], t)) as { chat?: string; title?: string };
    return { chat: v.chat ?? chat, title: v.title ?? "" };
  }
}
