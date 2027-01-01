// タスクごとのエージェントとの会話。Hermes の API サーバー（/api/sessions）に直接話しかける。
//
// - 会話の正本は Hermes のセッション（名前は inkvault-task-<タスク>-<エージェント>）。Inkvault は履歴を読んで見せるだけ
// - Hermes は「受け取り側が切れたら実行を止める」。画面を閉じても続くよう、ストリームはこのサーバーが持ち、
//   画面には別の SSE で中継する（切れても番号で続きから受け直せる）
// - 鍵（INKVAULT_HERMES_KEY・INKVAULT_HERMES_KEY_<名前>）はこのサーバーの中だけ。名前つきのプロファイルは、自分の鍵でないと通らない。画面にもログにも出さない
import { buildInput, type PhotoReader } from "./chat-photos";
import { CHAT_AGENT_RE, CONTEXT_CLOSE, FREE_CHAT_ID, CONTEXT_OPEN, chatSessionId, hasContext, itemsFromMessages, parseChatSessionId, type ChatEvent, type ChatHistoryRow, type ChatItem } from "../shared/task-chat";

export interface TaskChatConfig {
  /** 例: http://127.0.0.1:8642 */
  url: string;
  /** 名前なしで呼ぶ側（default プロファイル）の API_SERVER_KEY。空なら、その相手とは話せない */
  key: string;
  /** 名前つきのプロファイルの鍵（それぞれ自分の API_SERVER_KEY。default の鍵では通らない） */
  keys?: Record<string, string>;
  /** 名前を付けずに呼ぶ側のエージェント（Hermes の default プロファイル）。ほかは /p/<名前> */
  defaultAgent: string;
  /** 1回の返事を待つ上限（ミリ秒） */
  maxRunMs: number;
  /** 同時に動かせる数 */
  maxRuns: number;
  /**
   * 返事が最後まで届いたとき呼ぶ。watched は、いま画面でこの会話を見ている人がいるか。
   * 「見ている」は、つながりが残っているだけで本当は見ていないことがある（スマホで閉じた・裏に回した）ので、
   * 未読にするかどうかを watched で決めない。未読にして、見ている画面が自分で既読にする
   */
  onReply?: (taskId: number, agent: string, text: string, watched: boolean) => void;
  /** 実行が始まった / 終わった（通知欄の「作業中」の出し入れ） */
  onRun?: (taskId: number, agent: string, running: boolean) => void;
  /** 承認が必要になった（what あり）/ 答えた・終わった（what が null）。画面で見ている人がいれば呼ばない */
  onApproval?: (taskId: number, agent: string, requestId: string, what: string | null) => void;
  /** 実行が最後まで届いた（ok）／失敗した。つなぎ先の様子を知らせるため（止めた・時間切れ以外） */
  onOutcome?: (ok: boolean, detail: string) => void;
  /** 発言に付けた写真（/api/attachments/<id>）の中身を読む。無ければ写真は付けない */
  photos?: PhotoReader;
  /** 新規セッションの数の置き場（タスク × 相手ごとの、会話の数）。無ければ新規セッションは使えない（会話は1つだけ） */
  sessions?: { get(key: string): string | null; set(key: string, value: string): void };
}

/** 1つのタスク・1人の相手に作れる会話の数の上限 */
export const MAX_SESSIONS = 20;

export class ChatError extends Error {
  constructor(
    message: string,
    public status: 400 | 404 | 409 | 429 | 502 | 503,
  ) {
    super(message);
  }
}

export interface ChatTaskInfo {
  id: number;
  ref?: string | null;
  title: string;
  body: string;
  project?: string | null;
  due?: string | null;
  status: string;
}

type Listener = (ev: ChatEvent) => void;

interface Conv {
  key: string;
  taskId: number;
  /** 何番目の会話か（1＝最初。新規セッションで増える） */
  n: number;
  /** 通し番号。実行をまたいで増える（画面が続きから受け直せるように） */
  seq: number;
  /** いまの（直近の）実行の出来事 */
  events: ChatEvent[];
  /** いまの実行の最初の番号 - 1（画面が「この実行の頭から」受け直すために返す） */
  runBase: number;
  /** 実行前の履歴の行数。実行中は、履歴をここまでに切って返す（実行の中身は出来事から組み立てる） */
  baseRows: number;
  running: boolean;
  runId: string;
  abort: AbortController | null;
  listeners: Set<Listener>;
  /** 実行中に「順番待ち」で預かった発言（返事が終わったら、順に送る）。サーバーを再起動すると消える */
  queue: string[];
  /** 順番待ちを送るときに使う、直近の送信時のタスク情報 */
  task: ChatTaskInfo | null;
}

/** 順番待ちに預けられる数 */
export const MAX_QUEUE = 5;

/** 実行中に送るときの扱い。queue＝終わってから送る、interrupt＝いまの返事を止めてすぐ送る */
export type SendMode = "queue" | "interrupt";

/** SSE の1フレーム（event: と data:）を順に取り出す */
export function createSseParser(onFrame: (event: string, data: string) => void) {
  let buf = "";
  return (chunk: string) => {
    buf += chunk.replace(/\r\n/g, "\n");
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = "message";
      const data: string[] = [];
      for (const line of raw.split("\n")) {
        if (line.startsWith(":")) continue;
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (data.length) onFrame(event, data.join("\n"));
    }
  };
}

const clip = (s: string, n = 300) => (s.length > n ? `${s.slice(0, n)}…` : s);

export class TaskChat {
  private convs = new Map<string, Conv>();

  constructor(
    private cfg: TaskChatConfig,
    private fetchFn: typeof fetch = fetch,
  ) {}

  get enabled(): boolean {
    return this.agentIds().length > 0 && !!this.cfg.url;
  }

  private keyOf(agent: string): string {
    return agent === this.cfg.defaultAgent ? this.cfg.key : this.cfg.keys?.[agent] ?? "";
  }

  /** 鍵がある（＝話せる）相手。名前なしの相手が先 */
  agentIds(): string[] {
    const ids = Object.keys(this.cfg.keys ?? {}).filter((id) => id !== this.cfg.defaultAgent && this.keyOf(id));
    return [...(this.cfg.key ? [this.cfg.defaultAgent] : []), ...ids];
  }

  /** この相手の鍵を入れる環境変数の名前（案内用） */
  keyVar(agent: string): string {
    return agent === this.cfg.defaultAgent ? "INKVAULT_HERMES_KEY" : `INKVAULT_HERMES_KEY_${agent.toUpperCase()}`;
  }

  private base(agent: string): string {
    const root = this.cfg.url.replace(/\/+$/, "");
    return agent === this.cfg.defaultAgent ? root : `${root}/p/${encodeURIComponent(agent)}`;
  }

  private call(agent: string, path: string, init: RequestInit = {}): Promise<Response> {
    return this.fetchFn(`${this.base(agent)}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${this.keyOf(agent)}`, "Content-Type": "application/json", ...(init.headers as Record<string, string> | undefined) },
    });
  }

  private conv(taskId: number, agent: string, n = 1): Conv {
    const key = n > 1 ? `${taskId}:${agent}~${n}` : `${taskId}:${agent}`;
    let c = this.convs.get(key);
    if (!c) {
      c = { key, taskId, n, seq: 0, events: [], runBase: 0, baseRows: 0, running: false, runId: "", abort: null, listeners: new Set(), queue: [], task: null };
      this.convs.set(key, c);
    }
    return c;
  }

  private sessionKey = (taskId: number, agent: string) => `chat_sessions:${taskId}:${agent}`;

  /** このタスク・この相手の会話の数（最初の1つを含む） */
  sessionCount(taskId: number, agent: string): number {
    this.check(agent);
    const n = Number(this.cfg.sessions?.get(this.sessionKey(taskId, agent)));
    return Number.isSafeInteger(n) && n >= 1 ? Math.min(n, MAX_SESSIONS) : 1;
  }

  /** 新しい会話（新規セッション）を始める。番号を返す。いまの会話はそのまま残る */
  newSession(taskId: number, agent: string): number {
    this.check(agent);
    if (!this.cfg.sessions) throw new ChatError("新規セッションは使えません", 503);
    const n = this.sessionCount(taskId, agent) + 1;
    if (n > MAX_SESSIONS) throw new ChatError(`会話は ${MAX_SESSIONS} 個までです。古い会話は、新しいタスクで続けてください`, 409);
    this.cfg.sessions.set(this.sessionKey(taskId, agent), String(n));
    return n;
  }

  /**
   * Inkvault 経由で開いた会話の一覧（履歴）。Hermes のセッションの一覧から、Inkvault の決まった id のものだけを拾う。
   * 相手ごとに取り、中身の無い会話は除く。新しい順。Hermes につながらない相手は飛ばす（1人の失敗で全体を止めない）
   */
  async listSessions(): Promise<{ rows: ChatHistoryRow[]; failed: string[] }> {
    const rows: ChatHistoryRow[] = [];
    const failed: string[] = [];
    await Promise.all(
      this.agentIds().map(async (agent) => {
        try {
          for (let offset = 0; offset < 1000; offset += 200) {
            const res = await this.call(agent, `/api/sessions?limit=200&offset=${offset}`);
            if (!res.ok) throw new Error(String(res.status));
            const j = (await res.json()) as { data?: Record<string, unknown>[]; has_more?: boolean };
            const list = Array.isArray(j.data) ? j.data : [];
            for (const s of list) {
              const sp = parseChatSessionId(String(s.id ?? ""), agent);
              const messages = Number(s.message_count) || 0;
              if (!sp || messages < 1) continue;
              const at = Number(s.last_active ?? s.started_at) || 0;
              rows.push({
                taskId: sp.taskId,
                agent,
                n: sp.n,
                title: clip(String(s.title ?? "").replace(/^Inkvault\s*/, ""), 80),
                messages,
                // Hermes は秒で返す。ミリ秒に直す（すでにミリ秒の大きさならそのまま）
                at: at > 0 && at < 1e11 ? Math.round(at * 1000) : at,
                preview: clip(String(s.preview ?? "").replace(/\s+/g, " "), 100),
              });
            }
            if (!j.has_more || list.length === 0) break;
          }
        } catch {
          failed.push(agent);
        }
      }),
    );
    rows.sort((a, b) => b.at - a.at || b.taskId - a.taskId || a.n - b.n);
    return { rows, failed };
  }

  private check(agent: string) {
    if (!CHAT_AGENT_RE.test(agent)) throw new ChatError("不正なエージェント名", 400);
    if (!this.keyOf(agent) || !this.cfg.url) throw new ChatError(`${agent} との会話は設定されていません（${this.keyVar(agent)} に、そのプロファイルの API_SERVER_KEY を入れてください）`, 503);
  }

  private emit(c: Conv, type: string, data: Record<string, unknown>) {
    const ev: ChatEvent = { seq: ++c.seq, type, data };
    if (type === "run.completed" || type === "run.failed") {
      try {
        this.cfg.onOutcome?.(type === "run.completed", type === "run.completed" ? "さいごの実行は届いた" : `さいごの実行が失敗: ${String(data.error ?? "")}`);
      } catch {
        // 様子を残せなくても、会話は止めない
      }
    }
    c.events.push(ev);
    for (const l of c.listeners) {
      try {
        l(ev);
      } catch {
        // 1つの画面の失敗で、ほかの画面を止めない
      }
    }
  }

  /** Hermes のセッションの履歴の行（無ければ null） */
  private async rows(taskId: number, agent: string, n = 1): Promise<Record<string, unknown>[] | null> {
    let res: Response;
    try {
      res = await this.call(agent, `/api/sessions/${encodeURIComponent(chatSessionId(taskId, agent, n))}/messages?limit=500`);
    } catch (e) {
      throw new ChatError(`Hermes につながりません: ${clip(String(e instanceof Error ? e.message : e), 120)}`, 502);
    }
    if (res.status === 404) return null;
    if (res.status === 401 || res.status === 403) throw new ChatError(`Hermes の鍵が合いません（${this.keyVar(agent)}。${agent === this.cfg.defaultAgent ? "default" : `${agent} のプロファイル`}の API_SERVER_KEY と同じ値にしてください）`, 502);
    if (!res.ok) throw new ChatError(`Hermes が ${res.status} を返しました`, 502);
    const j = (await res.json()) as { data?: Record<string, unknown>[] };
    return Array.isArray(j.data) ? j.data : [];
  }

  /** 履歴と、いま動いているか・画面が受け直す起点の番号 */
  async history(taskId: number, agent: string, n = 1): Promise<{ items: ChatItem[]; running: boolean; after: number; queue: string[] }> {
    this.check(agent);
    const c = this.conv(taskId, agent, n);
    const rows = (await this.rows(taskId, agent, n)) ?? [];
    if (c.running) return { items: itemsFromMessages(rows.slice(0, c.baseRows)), running: true, after: c.runBase, queue: [...c.queue] };
    return { items: itemsFromMessages(rows), running: false, after: c.seq, queue: [...c.queue] };
  }

  private emitQueue(c: Conv) {
    // 実行の出来事（events）には積まない（受け直しで古い順番待ちが再生されないように）。画面には通し番号つきで流す
    const ev: ChatEvent = { seq: ++c.seq, type: "queue.updated", data: { items: [...c.queue] } };
    for (const l of c.listeners) {
      try {
        l(ev);
      } catch {
        // 1つの画面の失敗で、ほかの画面を止めない
      }
    }
  }

  /** 順番待ちを空にする（預けた発言を取り消す） */
  clearQueue(taskId: number, agent: string, n = 1): void {
    this.check(agent);
    const c = this.conv(taskId, agent, n);
    if (!c.queue.length) return;
    c.queue = [];
    this.emitQueue(c);
  }

  /** いまの通し番号（サーバーが再起動すると 0 から数え直す。画面が「番号が戻った」ことで再起動に気づく） */
  seqOf(taskId: number, agent: string, n = 1): number {
    this.check(agent);
    return this.conv(taskId, agent, n).seq;
  }

  /** 出来事を受け取る。after より後のものを先に渡し、以降は届くたびに渡す */
  subscribe(taskId: number, agent: string, after: number, cb: Listener, n = 1): () => void {
    this.check(agent);
    const c = this.conv(taskId, agent, n);
    for (const ev of c.events) if (ev.seq > after) cb(ev);
    c.listeners.add(cb);
    return () => c.listeners.delete(cb);
  }

  /** いまエージェントが返事をしている（動いている）タスクの id */
  workingTaskIds(): number[] {
    return [...new Set([...this.convs.values()].filter((c) => c.running && c.taskId !== FREE_CHAT_ID).map((c) => c.taskId))].sort((a, b) => a - b);
  }

  /** 実行中で、承認（コマンドの許可）の返事を待っているタスク。丸のアイコンで知らせる */
  waitingTaskIds(): number[] {
    const out = new Set<number>();
    for (const c of this.convs.values()) {
      if (!c.running || c.taskId === FREE_CHAT_ID) continue;
      const answered = new Set(c.events.filter((e) => e.type === "approval.answered").map((e) => e.data.request_id));
      if (c.events.some((e) => e.type === "approval.request" && !answered.has(e.data.request_id))) out.add(c.taskId);
    }
    return [...out].sort((a, b) => a - b);
  }

  private activeRuns(): number {
    let n = 0;
    for (const c of this.convs.values()) if (c.running) n++;
    return n;
  }

  /** 発言を送る。返事の中身は subscribe の出来事で届く（ここでは始めるところまで） */
  async send(task: ChatTaskInfo, agent: string, text: string, mode?: SendMode, n = 1): Promise<void> {
    this.check(agent);
    const input = text.trim();
    if (!input) throw new ChatError("発言が空です", 400);
    if (input.length > 20_000) throw new ChatError("発言が長すぎます（2万字まで）", 400);
    const c = this.conv(task.id, agent, n);
    c.task = task;
    if (c.running && mode === "queue") {
      if (c.queue.length >= MAX_QUEUE) throw new ChatError(`順番待ちは ${MAX_QUEUE} 件までです`, 429);
      c.queue.push(input);
      this.emitQueue(c);
      return;
    }
    if (c.running && mode === "interrupt") {
      // いまの返事を止めて、止まりきるのを待ってから送る（止めると、預けていた順番待ちは空になる）
      await this.stop(task.id, agent, n);
      for (let i = 0; i < 100 && c.running; i++) await new Promise((r) => setTimeout(r, 50));
    }
    if (c.running) throw new ChatError("まだ返事の途中です。順番待ちに入れるか、止めてから送ってください", 409);
    if (this.activeRuns() >= this.cfg.maxRuns) throw new ChatError("同時に動かせる数に達しています。少し待ってください", 429);
    const sessionId = chatSessionId(task.id, agent, n);
    c.running = true; // 場所を先に取る（同時に2回送られても1つだけ通す）
    let first = true;
    try {
      const rows = await this.rows(task.id, agent, n);
      if (rows === null) {
        const r = await this.call(agent, "/api/sessions", {
          method: "POST",
          body: JSON.stringify({ id: sessionId, title: `Inkvault ${task.id === FREE_CHAT_ID ? "" : `${task.ref ?? `#${task.id}`} `}${task.title}${n > 1 ? `（会話 ${n}）` : ""}`.slice(0, 120) }),
        });
        if (!r.ok && r.status !== 409) throw new ChatError(`会話を作れませんでした（Hermes が ${r.status}）`, 502);
      }
      c.baseRows = rows?.length ?? 0;
      // 前提は、会話の最初の発言にだけ付ける（以前からある会話は、まだ入っていなければ次の発言に1回だけ）
      first = !rows || !hasContext(rows);
    } catch (e) {
      c.running = false;
      throw e;
    }
    c.events = [];
    c.runBase = c.seq;
    c.runId = "";
    c.abort = new AbortController();
    const full = first ? `${CONTEXT_OPEN}\n${systemPrompt(task)}\n${CONTEXT_CLOSE}\n\n${input}` : input;
    let body: Awaited<ReturnType<typeof buildInput>>;
    try {
      body = await buildInput(full, this.cfg.photos);
    } catch (e) {
      c.running = false;
      throw new ChatError(e instanceof Error ? e.message : "写真を付けられません", 400);
    }
    this.emit(c, "user.message", { text: input });
    void this.pump(c, agent, sessionId, body);
  }

  private async pump(c: Conv, agent: string, sessionId: string, input: Awaited<ReturnType<typeof buildInput>>) {
    const abort = c.abort!;
    let ended = false;
    let completed = false;
    let lastText = "";
    const pending = new Set<string>();
    const hook = <A extends unknown[]>(fn: ((...a: A) => void) | undefined, ...a: A) => {
      try {
        fn?.(...a);
      } catch {
        // 通知に失敗しても、会話は止めない
      }
    };
    hook(this.cfg.onRun, c.taskId, agent, true);
    const timer = setTimeout(() => abort.abort(new Error("timeout")), this.cfg.maxRunMs);
    const feed = createSseParser((name, raw) => {
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return;
      }
      if (name === "done" || name === "run.started") {
        if (typeof data.run_id === "string") c.runId = data.run_id;
        return;
      }
      if (typeof data.run_id === "string" && !c.runId) c.runId = data.run_id;
      if (name.startsWith("run.") || name === "error") ended = true;
      if (name === "run.completed") completed = true;
      if (name === "assistant.delta" && typeof data.delta === "string") lastText += data.delta;
      if (name === "assistant.completed" && typeof data.content === "string" && data.content.trim()) lastText = data.content;
      if (name === "tool.started") lastText = "";
      if (name === "approval.request" && typeof data.request_id === "string" && c.listeners.size === 0) {
        pending.add(data.request_id);
        hook(this.cfg.onApproval, c.taskId, agent, data.request_id, [data.description, data.command].filter((x) => typeof x === "string" && x).join(" ").slice(0, 300) || "実行の許可");
      }
      this.emit(c, name, data);
    });
    try {
      const res = await this.call(agent, `/api/sessions/${encodeURIComponent(sessionId)}/chat/stream`, {
        method: "POST",
        body: JSON.stringify({ input }),
        headers: { Accept: "text/event-stream" },
        signal: abort.signal,
      });
      if (!res.ok || !res.body) {
        const detail = await res.text().catch(() => "");
        let msg = detail;
        try {
          const j = JSON.parse(detail) as { error?: { message?: string } };
          msg = j.error?.message ?? detail;
        } catch {
          // 本文が JSON でなければそのまま
        }
        throw new Error(`Hermes が ${res.status} を返しました${msg ? `: ${clip(msg)}` : ""}`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        feed(dec.decode(value, { stream: true }));
      }
    } catch (e) {
      if (!ended) {
        const timedOut = abort.signal.aborted && String((abort.signal.reason as Error | undefined)?.message) === "timeout";
        const stopped = abort.signal.aborted && !timedOut;
        if (stopped) this.emit(c, "run.cancelled", {});
        else this.emit(c, "run.failed", { error: timedOut ? `時間切れです（${Math.round(this.cfg.maxRunMs / 60000)}分）` : clip(String(e instanceof Error ? e.message : e)) });
        ended = true;
      }
    } finally {
      clearTimeout(timer);
      hook(this.cfg.onRun, c.taskId, agent, false);
      for (const id of pending) hook(this.cfg.onApproval, c.taskId, agent, id, null);
      if (!ended) this.emit(c, "run.failed", { error: "Hermes との接続が途中で切れました" });
      c.running = false;
      c.abort = null;
      // 順番待ちは、返事が最後まで届いたときだけ次を送る（止めた・失敗したときは、勝手に続けず空にする）
      const had = c.queue.length > 0;
      const next = completed ? c.queue.shift() : undefined;
      if (!completed) c.queue = [];
      if (had) this.emitQueue(c); // 順番待ちが無いときは何も流さない（通し番号を進めない）
      if (next !== undefined && c.task) {
        const task = c.task;
        this.send(task, agent, next, undefined, c.n).catch((e) => this.emit(c, "run.failed", { error: `順番待ちの発言を送れませんでした: ${clip(String(e instanceof Error ? e.message : e), 120)}` }));
      }
      // 画面で見ている人がいなければ、新しい返事が来たことを未読で知らせる
      if (completed) {
        try {
          this.cfg.onReply?.(c.taskId, agent, lastText, c.listeners.size > 0);
        } catch {
          // 未読にできなくても、会話は止めない
        }
      }
    }
  }

  /** 承認（コマンドの実行の許可）に答える */
  async approve(taskId: number, agent: string, requestId: string, choice: string, n = 1): Promise<void> {
    this.check(agent);
    const c = this.conv(taskId, agent, n);
    const req = [...c.events].reverse().find((e) => e.type === "approval.request" && e.data.request_id === requestId);
    if (!c.running || !req) throw new ChatError("この承認はもう受け付けていません", 409);
    const choices = Array.isArray(req.data.choices) ? (req.data.choices as unknown[]).map(String) : ["once", "deny"];
    if (!choices.includes(choice)) throw new ChatError("選べない答えです", 400);
    const runId = String(req.data.run_id ?? c.runId);
    const body: Record<string, unknown> = { choice, request_id: requestId };
    if (typeof req.data.execution_generation === "number") body.execution_generation = req.data.execution_generation;
    const r = await this.call(agent, `/v1/runs/${encodeURIComponent(runId)}/approval`, { method: "POST", body: JSON.stringify(body) });
    if (!r.ok) throw new ChatError(`承認を送れませんでした（Hermes が ${r.status}）`, 502);
    this.emit(c, "approval.answered", { request_id: requestId, choice });
    try {
      this.cfg.onApproval?.(taskId, agent, requestId, null);
    } catch {
      // 通知の消去に失敗しても続ける
    }
  }

  /** 返事の途中で止める */
  async stop(taskId: number, agent: string, n = 1): Promise<void> {
    this.check(agent);
    const c = this.conv(taskId, agent, n);
    if (!c.running) return;
    if (c.runId) {
      try {
        const r = await this.call(agent, `/v1/runs/${encodeURIComponent(c.runId)}/stop`, { method: "POST", body: "{}" });
        if (r.ok) return; // 止まると Hermes が run.cancelled を流す
      } catch {
        // 止める口が使えなければ、つなぎを切る（Hermes は受け取り側が切れると実行を止める）
      }
    }
    c.abort?.abort();
  }
}

/**
 * エージェントに、会話の最初の発言で1回だけ渡す前提（発言の前に囲んで付ける。履歴は Hermes が持つので、以降の発言には付けない）。
 * 「いま、このタスクの画面から話しかけている」ことと、タスクの中身・読み書きの道具を伝える。
 * これが無いと、エージェントは「どのタスクの話か」を毎回聞き返すことになる。
 */
export function systemPrompt(t: ChatTaskInfo): string {
  if (t.id === FREE_CHAT_ID) return freePrompt();
  const ref = t.ref ?? `#${t.id}`;
  const meta = [`状態: ${t.status}`, t.project ? `プロジェクト: ${t.project}` : "", t.due ? `期日: ${t.due}` : ""].filter(Boolean).join(" / ");
  return [
    `## いまの状況`,
    `とうまさんは Inkvault アプリで、次のタスクの画面を開き、その中の chat から話しかけています。この会話のあいだ、「これ」「このタスク」「この件」は、すべてこのタスクのことです。どのタスクかを聞き返さず、このタスクを前提に答えてください。（この囲みは会話の最初にだけ付いています）`,
    ``,
    `- タスク: ${ref}（数字の id: ${t.id}）「${t.title}」`,
    `- ${meta}`,
    ``,
    `## 本文（会話を始めた時点のもの。あとで変わっていることもあるので、最新は task_get で）`,
    t.body.trim() ? clip(t.body.trim(), 4000) : "なし",
    ``,
    `## 使える道具`,
    `Inkvault の道具（MCP）が使えるなら、記録（コメント・履歴）まで読むには task_get（id: ${t.id}）、ほかのエージェントや別の会話（セッション）とこのタスクで話した内容は task_chat_get（id: ${t.id}）、コメントは task_comment、状態の変更は task_status、メモは memo_get が使えます。頼まれていない変更はしないでください。`,
  ].join("\n");
}

/** タスクに結び付けない会話（チャットの画面）の前提。どのタスクの話かは決まっていない */
export function freePrompt(): string {
  return [
    `## いまの状況`,
    `とうまさんは Inkvault アプリの「Agent」の画面から話しかけています。特定のタスクの画面ではないので、「これ」「このタスク」と言われても、特定のタスクを指すとは限りません。話の流れで分からなければ聞き返してください。（この囲みは会話の最初にだけ付いています）`,
    ``,
    `## 使える道具`,
    `Inkvault の道具（MCP）が使えるなら、タスクの検索は task_find・task_list、タスクの中身は task_get、コメントは task_comment、メモは memo_list・memo_get が使えます。頼まれていない変更はしないでください。`,
  ].join("\n");
}
