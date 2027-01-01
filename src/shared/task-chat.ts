// タスクごとのエージェントとの会話。表示用の項目と、Hermes の出来事（SSE）・履歴の行からの組み立て。
// サーバー（履歴を返す）と画面（ライブで足す）が同じ関数を使い、再読み込みしても同じ見た目になるようにする。

export type ChatTool = {
  kind: "tool";
  /** Hermes の tool_call_id。無ければ連番から作る */
  id: string;
  name: string;
  /** 引数（JSON で読めたらオブジェクト、読めなければ文字列） */
  args: unknown;
  /** 実行中の短い見出し（Hermes が付ける） */
  preview: string;
  /** 実行結果（履歴では本文。ライブでは終わったときの見出し） */
  result: string;
  status: "running" | "done" | "error";
};

export type ChatApproval = {
  kind: "approval";
  runId: string;
  requestId: string;
  command: string;
  description: string;
  choices: string[];
  /** 押した答え。まだなら null */
  answered: string | null;
};

export type ChatItem =
  /** pending: 画面が先に出した仮の発言（サーバーの user.message が来たら本物に置き換える）。lid: 送り失敗で外すときの目印 */
  | { kind: "user"; text: string; at?: number; pending?: boolean; lid?: string }
  | { kind: "assistant"; text: string; streaming: boolean; at?: number }
  | { kind: "thinking"; text: string; streaming: boolean }
  | { kind: "note"; text: string }
  | ChatTool
  | ChatApproval
  | { kind: "error"; text: string };

/** サーバー → 画面に流す1つの出来事（SSE の1フレーム） */
export interface ChatEvent {
  /** 1つの実行の中の通し番号（再接続で続きから送るために使う） */
  seq: number;
  /** Hermes のイベント名（assistant.delta・tool.started など）。画面用に足したもの: run.stopped */
  type: string;
  data: Record<string, unknown>;
}

export interface ChatUsage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
}

/** タスク × エージェントの会話の名前（Hermes のセッション id）。決まった形なので対応表は要らない */
export function chatSessionId(taskId: number, agent: string, n = 1): string {
  return n > 1 ? `inkvault-task-${taskId}-${agent}-s${n}` : `inkvault-task-${taskId}-${agent}`;
}

/** Hermes のセッション id から、タスク・会話の番号に戻す（相手は分かっている）。Inkvault のものでなければ null */
export function parseChatSessionId(id: string, agent: string): { taskId: number; n: number } | null {
  const esc = agent.replace(/[^A-Za-z0-9_-]/g, "");
  if (esc !== agent) return null;
  const m = new RegExp(`^inkvault-task-(\\d{1,9})-${esc}(?:-s([2-9]|[1-9]\\d{1,2}))?$`).exec(id);
  return m ? { taskId: Number(m[1]), n: m[2] ? Number(m[2]) : 1 } : null;
}

/** 会話の一覧（履歴）の1行 */
export interface ChatHistoryRow {
  taskId: number;
  agent: string;
  n: number;
  /** タスクの題（タスクに結び付かない会話は「チャット」）。Hermes の題から Inkvault の接頭辞を除いたもの */
  title: string;
  messages: number;
  /** 最後に動いた時刻（ミリ秒）。分からなければ 0 */
  at: number;
  preview: string;
}

/** 画面・API での会話の呼び名。1つめは相手の名前だけ（`reki`）、2つめ以降は `reki~2`。同じタスク・同じ相手で、新しい会話（新規セッション）を始められる */
export function splitChatAgent(v: string): { agent: string; n: number } | null {
  const m = /^([A-Za-z0-9_-]{1,32})(?:~([2-9]|[1-9]\d{1,2}))?$/.exec(v);
  return m ? { agent: m[1], n: m[2] ? Number(m[2]) : 1 } : null;
}
export const joinChatAgent = (agent: string, n: number) => (n > 1 ? `${agent}~${n}` : agent);

/** タスクに結び付けない会話（チャットの画面）の場所。タスクの番号は 1 から始まるので 0 は実在しない */
export const FREE_CHAT_ID = 0;

export const CHAT_AGENT_RE = /^[A-Za-z0-9_-]{1,32}$/;

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));

/** content は文字列か、[{type:"text", text}] の並び */
export function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    // 本文に写真の場所（/api/attachments/…）が入っていれば、画像の部品は「[画像]」にしない（本文の写真として出すので）
    const inText = content.some((p) => typeof (p as { text?: unknown })?.text === "string" && /\/api\/attachments\/[0-9a-f]{24}/.test((p as { text: string }).text));
    return content
      .map((p) => (typeof p === "string" ? p : (p as { text?: string }).text ?? ((p as { type?: string }).type === "image_url" && !inText ? "[画像]" : "")))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/** 引数は JSON の文字列で来ることがある */
export function parseArgs(v: unknown): unknown {
  if (typeof v !== "string") return v ?? {};
  const t = v.trim();
  if (!t) return {};
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
}

let seqId = 0;
const newId = () => `t${++seqId}`;

/** 末尾にある「流れている最中」の項目を閉じる（ツールが始まる・次の種類が来るとき） */
function closeStreaming(items: ChatItem[]): ChatItem[] {
  let changed = false;
  const out = items.map((it) => {
    if ((it.kind === "assistant" || it.kind === "thinking") && it.streaming) {
      changed = true;
      return { ...it, streaming: false };
    }
    return it;
  });
  return changed ? out : items;
}

/** ライブの出来事を1つ反映する。items は変えず、新しい配列を返す */
export function applyChatEvent(items: ChatItem[], ev: { type: string; data: Record<string, unknown> }): ChatItem[] {
  const d = ev.data;
  // run.completed / run.failed / run.cancelled のほか、run.<状態> は全部「終わった」として扱う（run.started はサーバーで外す）
  const type = ev.type.startsWith("run.") && ev.type !== "run.started" && !["run.failed", "run.cancelled", "run.stopped"].includes(ev.type) ? "run.completed" : ev.type;
  switch (type) {
    case "user.message": {
      // 先に出した仮の発言があれば、それを本物にする（二重に出さない）
      const at = items.findLastIndex((it) => it.kind === "user" && it.pending && it.text === str(d.text));
      if (at >= 0) return closeStreaming(items.map((it, i) => (i === at ? { kind: "user" as const, text: str(d.text), at: Date.now() } : it)));
      return [...closeStreaming(items), { kind: "user", text: str(d.text), at: Date.now() }];
    }
    case "approval.answered":
      return markApproval(items, str(d.request_id), str(d.choice));
    case "assistant.delta": {
      const delta = str(d.delta);
      if (!delta) return items;
      const last = items[items.length - 1];
      if (last?.kind === "assistant" && last.streaming) return [...items.slice(0, -1), { ...last, text: last.text + delta }];
      return [...closeStreaming(items), { kind: "assistant", text: delta, streaming: true }];
    }
    case "tool.progress": {
      // reasoning（考え中）。tool_name が _thinking のものだけ。ほかの進み具合は見出しに反映する
      const name = str(d.tool_name);
      const delta = str(d.delta);
      if (name && name !== "_thinking") {
        const i = findRunningTool(items, "", name);
        return i < 0 || !delta ? items : items.map((it, k) => (k === i && it.kind === "tool" ? { ...it, preview: delta } : it));
      }
      if (!delta) return items;
      const last = items[items.length - 1];
      if (last?.kind === "thinking" && last.streaming) return [...items.slice(0, -1), { ...last, text: last.text + delta }];
      return [...closeStreaming(items), { kind: "thinking", text: delta, streaming: true }];
    }
    case "assistant.commentary": {
      // 道具のそばの途中の発言。もう delta で流れていれば足さない
      const text = str(d.text);
      if (!text.trim() || d.already_streamed) return items;
      return [...closeStreaming(items), { kind: "assistant", text, streaming: false }];
    }
    case "tool.started": {
      const id = str(d.tool_call_id) || newId();
      const t: ChatTool = { kind: "tool", id, name: str(d.tool_name) || "tool", args: parseArgs(d.args), preview: str(d.preview), result: "", status: "running" };
      return [...closeStreaming(items), t];
    }
    case "tool.completed":
    case "tool.failed": {
      const i = findRunningTool(items, str(d.tool_call_id), str(d.tool_name));
      const status = ev.type === "tool.failed" ? "error" : "done";
      if (i < 0) {
        const t: ChatTool = { kind: "tool", id: str(d.tool_call_id) || newId(), name: str(d.tool_name) || "tool", args: parseArgs(d.args), preview: str(d.preview), result: "", status };
        return [...items, t];
      }
      return items.map((it, k) => (k === i && it.kind === "tool" ? { ...it, status, preview: str(d.preview) || it.preview, args: d.args !== undefined && d.args !== null ? parseArgs(d.args) : it.args } : it));
    }
    case "approval.request": {
      const choices = Array.isArray(d.choices) ? d.choices.map(str) : ["once", "deny"];
      return [
        ...closeStreaming(items),
        { kind: "approval", runId: str(d.run_id), requestId: str(d.request_id), command: str(d.command), description: str(d.description), choices, answered: null },
      ];
    }
    case "assistant.completed": {
      // 最後の1通の本文が確定する。ツールのあとに何も流れていなければ、ここで足す
      const content = str(d.content);
      const closed = closeStreaming(items);
      if (!content.trim()) return closed;
      let lastTool = -1;
      closed.forEach((it, k) => {
        if (it.kind === "tool" || it.kind === "user") lastTool = k;
      });
      for (let k = closed.length - 1; k > lastTool; k--) {
        const it = closed[k];
        if (it.kind === "assistant") return closed.map((x, j) => (j === k ? { ...it, text: content } : x));
      }
      return [...closed, { kind: "assistant", text: content, streaming: false }];
    }
    case "run.completed":
    case "run.failed":
    case "run.cancelled":
    case "run.stopped": {
      // 終わった。動いたまま残ったツール・答えていない承認は止まったことにする
      const closed = closeStreaming(items).map((it): ChatItem => (it.kind === "tool" && it.status === "running" ? { ...it, status: "error" } : it));
      if (type === "run.cancelled" || type === "run.stopped") return [...closed, { kind: "note", text: "止めました" }];
      if (type === "run.failed") {
        const why = str(d.error) || str(d.message);
        return [...closed, { kind: "error", text: why ? `うまくいきませんでした: ${why}` : "うまくいきませんでした" }];
      }
      return closed;
    }
    case "error":
      return [...closeStreaming(items).map((it): ChatItem => (it.kind === "tool" && it.status === "running" ? { ...it, status: "error" } : it)), { kind: "error", text: str(d.message) || "エラー" }];
    default:
      return items;
  }
}

function findRunningTool(items: ChatItem[], id: string, name: string): number {
  if (id) {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.kind === "tool" && it.id === id) return i;
    }
  }
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === "tool" && it.status === "running" && (!name || it.name === name)) return i;
  }
  return -1;
}

/** 返事の途中か（user.message のあと、run.* か error が来るまで） */
export function isRunning(items: ChatItem[]): boolean {
  return items.some((it) => (it.kind === "assistant" || it.kind === "thinking") && it.streaming) || items.some((it) => it.kind === "tool" && it.status === "running") || items.some((it) => it.kind === "approval" && it.answered === null);
}

/** 答えを押した承認に印を付ける */
export function markApproval(items: ChatItem[], requestId: string, choice: string): ChatItem[] {
  return items.map((it) => (it.kind === "approval" && it.requestId === requestId ? { ...it, answered: choice } : it));
}

/** 最初の発言の前に付ける、タスクの前提の囲み。履歴の画面では取り除く */
export const CONTEXT_OPEN = "<inkvault-task-context>";
export const CONTEXT_CLOSE = "</inkvault-task-context>";
const CONTEXT_RE = new RegExp(`${CONTEXT_OPEN}[\\s\\S]*?${CONTEXT_CLOSE}\\s*`, "g");
export const stripContext = (text: string): string => text.replace(CONTEXT_RE, "");
/** 会話の履歴に、前提がもう入っているか（入っていなければ、次の発言に付ける） */
export const hasContext = (rows: Record<string, unknown>[]): boolean => rows.some((r) => r.role === "user" && JSON.stringify(r.content ?? "").includes(CONTEXT_OPEN));

/** Hermes の履歴の行（GET /api/sessions/:id/messages の data）から、表示の項目を組み立てる */
export function itemsFromMessages(rows: Record<string, unknown>[]): ChatItem[] {
  const items: ChatItem[] = [];
  const toolAt = new Map<string, number>();
  const atOf = (r: Record<string, unknown>) => {
    const t = Number(r.timestamp);
    return Number.isFinite(t) && t > 0 ? (t < 1e12 ? t * 1000 : t) : undefined;
  };
  for (const r of rows) {
    const role = str(r.role);
    if (role === "user") {
      const text = stripContext(textOfContent(r.content));
      if (text.trim()) items.push({ kind: "user", text, at: atOf(r) });
    } else if (role === "assistant") {
      const reasoning = str(r.reasoning_content) || str(r.reasoning);
      if (reasoning.trim()) items.push({ kind: "thinking", text: reasoning, streaming: false });
      const text = textOfContent(r.content);
      if (text.trim()) items.push({ kind: "assistant", text, streaming: false, at: atOf(r) });
      if (Array.isArray(r.tool_calls)) {
        for (const c of r.tool_calls as Record<string, unknown>[]) {
          const fn = (c.function ?? {}) as Record<string, unknown>;
          const id = str(c.id) || str(c.call_id) || newId();
          toolAt.set(id, items.length);
          items.push({ kind: "tool", id, name: str(fn.name) || str(c.name) || "tool", args: parseArgs(fn.arguments ?? c.arguments), preview: "", result: "", status: "done" });
        }
      }
    } else if (role === "tool") {
      const id = str(r.tool_call_id);
      const i = toolAt.get(id);
      const result = textOfContent(r.content);
      if (i !== undefined && items[i]?.kind === "tool") {
        const t = items[i] as ChatTool;
        items[i] = { ...t, result, name: t.name === "tool" && r.tool_name ? str(r.tool_name) : t.name };
      } else items.push({ kind: "tool", id: id || newId(), name: str(r.tool_name) || "tool", args: {}, preview: "", result, status: "done" });
    }
  }
  return items;
}

/** ツールの見出し（引数から短く）。長いものは切る */
export function toolSummary(t: ChatTool): string {
  if (t.preview) return t.preview.slice(0, 120);
  const a = t.args;
  if (a && typeof a === "object") {
    const o = a as Record<string, unknown>;
    for (const k of ["command", "cmd", "query", "q", "path", "file_path", "url", "title", "text", "id", "name"]) {
      const v = o[k];
      if (typeof v === "string" || typeof v === "number") return String(v).replace(/\s+/g, " ").slice(0, 120);
    }
    const first = Object.values(o).find((v) => typeof v === "string" || typeof v === "number");
    if (first !== undefined) return String(first).replace(/\s+/g, " ").slice(0, 120);
    return "";
  }
  return typeof a === "string" ? a.replace(/\s+/g, " ").slice(0, 120) : "";
}
