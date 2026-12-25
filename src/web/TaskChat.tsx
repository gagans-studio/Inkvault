// タスクの詳細の「話す」欄。タスクごとに、Hermes のエージェントと会話する。
// 考え中（thinking）・道具の呼び出し（引数と結果）・承認・本文を、流れるまま見せる。
import { useCallback, useEffect, useRef, useState } from "react";
import { applyChatEvent, isRunning, markApproval, toolSummary, type ChatApproval, type ChatEvent, type ChatItem, type ChatTool } from "../shared/task-chat";
import { Author } from "./author";
import { ChoiceContext, RichText } from "./markdown";
import { json } from "./memo-light";

type Agent = { id: string; name: string };

const LAST_AGENT = "inkvault-chat-agent";
const CHOICE_LABEL: Record<string, string> = { once: "今回だけ許可", session: "この会話の間は許可", always: "いつも許可", deny: "許可しない" };

const pretty = (v: unknown, max = 4000) => {
  const s = typeof v === "string" ? v : JSON.stringify(v, null, 2) ?? "";
  return s.length > max ? `${s.slice(0, max)}\n…（${s.length - max} 字省略）` : s;
};

export function TaskChat({ taskId, preferred }: { taskId: number; preferred?: string | null }) {
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [agent, setAgent] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/task-chat/agents")
      .then((r) => json<{ enabled: boolean; agents: Agent[] }>(r))
      .then((x) => {
        setEnabled(x.enabled);
        setAgents(x.agents);
        const saved = localStorage.getItem(LAST_AGENT);
        const pick = [preferred?.toLowerCase(), saved].find((id) => id && x.agents.some((a) => a.id === id));
        setAgent(pick ?? x.agents[0]?.id ?? null);
      })
      .catch(() => setAgents([]));
  }, [preferred]);

  if (agents === null) return null;
  if (!enabled || agents.length === 0)
    return (
      <section className="mt-6 border-t border-line pt-4" aria-label="話す">
        <div className="pb-1 text-[12px] font-semibold text-mute">話す</div>
        <div className="text-[12.5px] text-mute">エージェントと話すには、サーバーに Hermes の鍵を設定してください（mica は INKVAULT_HERMES_KEY、ほかは INKVAULT_HERMES_KEY_名前。値は各プロファイルの API_SERVER_KEY）。</div>
      </section>
    );
  return (
    <section className="mt-6 border-t border-line pt-4" aria-label="話す">
      <div className="flex flex-wrap items-center gap-1.5 pb-2">
        <span className="mr-1 text-[12px] font-semibold text-mute">話す</span>
        {agents.map((a) => (
          <button
            key={a.id}
            onClick={() => {
              setAgent(a.id);
              localStorage.setItem(LAST_AGENT, a.id);
            }}
            aria-pressed={agent === a.id}
            className={`inline-flex min-h-8 items-center gap-1 rounded-full border px-2.5 text-[12.5px] ${agent === a.id ? "border-ink bg-chip text-ink" : "border-line-2 text-ink-2 hover:text-ink"}`}
          >
            <Author a={a.id} size={16} name />
          </button>
        ))}
      </div>
      {agent && <Conversation key={`${taskId}:${agent}`} taskId={taskId} agent={agent} />}
    </section>
  );
}

function Conversation({ taskId, agent }: { taskId: number; agent: string }) {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [running, setRunning] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const url = `/api/task-chat/${taskId}/${agent}`;

  const load = useCallback(async () => {
    const r = await json<{ items: ChatItem[]; running: boolean; after: number }>(await fetch(url));
    return r;
  }, [url]);

  // 履歴を読んでから、続きの出来事を受ける（途中のものは、その実行の頭から）
  useEffect(() => {
    let es: EventSource | null = null;
    let dead = false;
    let refetch: ReturnType<typeof setTimeout> | null = null;
    load()
      .then((h) => {
        if (dead) return;
        setItems(h.items);
        setRunning(h.running);
        setLoaded(true);
        es = new EventSource(`${url}/stream?after=${h.after}`);
        es.addEventListener("chat", (m) => {
          const ev = JSON.parse((m as MessageEvent).data) as ChatEvent;
          setItems((cur) => applyChatEvent(cur, ev));
          if (ev.type === "user.message") setRunning(true);
          else if ((ev.type.startsWith("run.") && ev.type !== "run.started") || ev.type === "error") {
            setRunning(false);
            // 終わったら、Hermes に残った正式な履歴（道具の結果まで）に置き換える
            if (refetch) clearTimeout(refetch);
            refetch = setTimeout(() => void load().then((r) => !dead && r.items.length > 0 && setItems(r.items)).catch(() => {}), 400);
          }
        });
      })
      .catch((e) => {
        if (dead) return;
        setError(e instanceof Error ? e.message : String(e));
        setLoaded(true);
      });
    return () => {
      dead = true;
      if (refetch) clearTimeout(refetch);
      es?.close();
    };
  }, [load, url]);

  // 下を見ているときだけ、流れに合わせて追いかける
  useEffect(() => {
    if (stick.current) endRef.current?.scrollIntoView({ block: "end" });
  }, [items]);

  const send = async (override?: string) => {
    const t = (override ?? text).trim();
    if (!t || sending || running) return;
    setSending(true);
    setError(null);
    try {
      const r = await fetch(`${url}/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: t }) });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!r.ok || j.ok === false) throw new Error(j.error ?? `送れませんでした（${r.status}）`);
      if (override === undefined) setText("");
      stick.current = true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };
  const stop = () => void fetch(`${url}/stop`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => {});
  const approve = async (a: ChatApproval, choice: string) => {
    setItems((cur) => markApproval(cur, a.requestId, choice));
    try {
      const r = await fetch(`${url}/approval`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: a.requestId, choice }) });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(j.error ?? `答えを送れませんでした（${r.status}）`);
    } catch (e) {
      setItems((cur) => cur.map((it) => (it.kind === "approval" && it.requestId === a.requestId ? { ...it, answered: null } : it)));
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const busy = running || isRunning(items);
  return (
    <div>
      <div
        ref={boxRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
        className="flex max-h-[62vh] min-h-24 flex-col gap-2.5 overflow-y-auto rounded-lg border border-line bg-panel p-2.5"
        aria-live="polite"
      >
        {!loaded && <div className="text-[12.5px] text-mute">読み込み中…</div>}
        {loaded && items.length === 0 && <div className="text-[12.5px] text-mute">まだ会話はありません。このタスクのことを、{<Author a={agent} size={14} name />}に話しかけてみましょう。</div>}
        {items.map((it, i) => {
          const el = <Item key={i} it={it} agent={agent} onApprove={approve} />;
          if (it.kind !== "assistant") return el;
          // 返事の中の選択肢は、いちばん新しい返事のものだけ押せる。押すとその文を送る
          const next = items[i + 1];
          return (
            <ChoiceContext.Provider key={i} value={{ onChoose: (t) => void send(t), active: i === items.length - 1 && !busy && !sending, chosen: next?.kind === "user" ? next.text : undefined }}>
              {el}
            </ChoiceContext.Provider>
          );
        })}
        {busy && <div className="flex items-center gap-1.5 text-[11.5px] text-mute"><span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-ink-2" />動いています</div>}
        <div ref={endRef} />
      </div>
      {error && <div role="alert" className="mt-2 rounded-lg bg-chip px-3 py-2 text-[12.5px] text-ink-2">{error}</div>}
      <div className="mt-2 flex items-end gap-2 rounded-lg border border-line-2 bg-panel px-3 py-1.5">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          rows={Math.min(6, Math.max(1, text.split("\n").length))}
          placeholder={busy ? "返事の途中です（止めるか、終わるのを待ちます）" : "話しかける（Enter で送る・Shift+Enter で改行）"}
          aria-label="話しかける"
          className="min-h-9 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[13.5px] text-ink outline-none placeholder:text-mute"
        />
        {busy ? (
          <button onClick={stop} className="min-h-9 flex-none rounded-md px-2.5 text-[12.5px] font-semibold text-ink-2 hover:text-ink">止める</button>
        ) : (
          <button onClick={() => void send()} disabled={!text.trim() || sending} className="min-h-9 flex-none rounded-md px-2.5 text-[12.5px] font-semibold text-ink disabled:text-mute">送る</button>
        )}
      </div>
    </div>
  );
}

function Item({ it, agent, onApprove }: { it: ChatItem; agent: string; onApprove: (a: ChatApproval, choice: string) => void }) {
  switch (it.kind) {
    case "user":
      return (
        <div className="flex justify-end">
          <div className="max-w-[88%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-chip px-3 py-2 text-[13.5px] text-ink">{it.text}</div>
        </div>
      );
    case "assistant":
      return (
        <div className="flex gap-2">
          <Author a={agent} size={20} />
          <div className="min-w-0 flex-1 break-words text-[13.5px] leading-relaxed text-ink">
            <RichText text={it.text} />
            {it.streaming && <span className="ml-0.5 inline-block h-3.5 w-1 animate-pulse bg-ink-2 align-middle" />}
          </div>
        </div>
      );
    case "thinking":
      return (
        <details open={it.streaming} className="ml-7 rounded-lg border border-dashed border-line-2 px-2.5 py-1.5 text-[12px] text-mute">
          <summary className="cursor-pointer select-none">{it.streaming ? "考えています…" : "考えたこと"}</summary>
          <div className="mt-1 whitespace-pre-wrap break-words text-ink-2">{it.text}</div>
        </details>
      );
    case "tool":
      return <ToolCard t={it} />;
    case "approval":
      return (
        <div role="group" aria-label="許可のお願い" className="ml-7 rounded-lg border border-line-2 bg-chip px-3 py-2 text-[12.5px]">
          <div className="font-semibold text-ink">許可のお願い</div>
          {it.description && <div className="mt-0.5 text-ink-2">{it.description}</div>}
          {it.command && <pre className="my-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-panel p-2 font-mono text-[11.5px] text-ink-2">{it.command}</pre>}
          {it.answered ? (
            <div className="text-mute">答え: {CHOICE_LABEL[it.answered] ?? it.answered}</div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {it.choices.map((c) => (
                <button key={c} onClick={() => onApprove(it, c)} className={`min-h-8 rounded-md border px-2.5 text-[12.5px] ${c === "deny" ? "border-line-2 text-ink-2" : "border-ink font-semibold text-ink"}`}>
                  {CHOICE_LABEL[c] ?? c}
                </button>
              ))}
            </div>
          )}
        </div>
      );
    case "note":
      return <div className="text-center text-[11.5px] text-mute">{it.text}</div>;
    case "error":
      return <div role="alert" className="ml-7 rounded-lg bg-chip px-3 py-2 text-[12.5px] text-ink-2">{it.text}</div>;
  }
}

function ToolCard({ t }: { t: ChatTool }) {
  const hasArgs = t.args && typeof t.args === "object" ? Object.keys(t.args as object).length > 0 : !!t.args;
  const dot = t.status === "running" ? "animate-pulse bg-ink-2" : t.status === "error" ? "bg-red-500" : "bg-green-600";
  return (
    <details className="ml-7 rounded-lg border border-line-2 px-2.5 py-1.5 text-[12px]">
      <summary className="flex cursor-pointer select-none items-center gap-1.5">
        <span className={`inline-block h-2 w-2 flex-none rounded-full ${dot}`} aria-label={t.status === "running" ? "実行中" : t.status === "error" ? "失敗" : "完了"} />
        <span className="flex-none font-mono font-semibold text-ink">{t.name}</span>
        <span className="min-w-0 flex-1 truncate text-mute">{toolSummary(t)}</span>
      </summary>
      {hasArgs && (
        <>
          <div className="mt-1.5 text-[11px] font-semibold text-mute">引数</div>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-chip p-2 font-mono text-[11.5px] text-ink-2">{pretty(t.args)}</pre>
        </>
      )}
      {t.result && (
        <>
          <div className="mt-1.5 text-[11px] font-semibold text-mute">結果</div>
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all rounded bg-chip p-2 font-mono text-[11.5px] text-ink-2">{pretty(t.result, 6000)}</pre>
        </>
      )}
    </details>
  );
}
