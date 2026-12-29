// タスクの chat カードの中身。新しい連絡（いまは Beeper）への返信。
// 上に相手とのやり取り、下に入力欄。エージェントが MCP（reply_draft）で入れた案は、入力欄にそのまま入る。
// 送るのは、ここの「送る」を押したときだけ（押した端末が持っている文を送る）。エージェントには送る道が無い。
import { useCallback, useEffect, useRef, useState } from "react";
import type { AppTask, AppTaskEvent } from "../shared/types";
import { Author } from "./author";
import { json } from "./memo-light";
import { plainText, typeLabel, type ReplyMessage } from "../shared/beeper-chat";
import { buildRows, hm, pieces } from "./reply-view";

interface Draft {
  text: string;
  author: string;
  updatedAt: number;
}
interface View {
  enabled: boolean;
  reason?: string;
  chat: string | null;
  title?: string;
  network?: string;
  kind?: string;
  messages: ReplyMessage[];
  error?: string;
  draft: Draft | null;
}

const DONE_KEY = "inkvault-reply-done";
const POLL_MS = 15_000;

export function TaskReply({ taskId, onSent }: { taskId: number; onSent: (r: { task: AppTask; events: AppTaskEvent[] }) => void }) {
  const [view, setView] = useState<View | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(() => (typeof localStorage === "undefined" ? true : localStorage.getItem(DONE_KEY) !== "0"));
  /** 入力欄に入れた最新の案の時刻（エージェントの案だけ数える）と、オーナーが手を入れたか */
  const applied = useRef(0);
  const dirty = useRef(false);
  const [fresh, setFresh] = useState<Draft | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 送ったばかりで、まだ Beeper 側のやり取りに現れていない自分の発言 */
  const [pending, setPending] = useState<ReplyMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const last = useRef("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const v = await json<View>(await fetch(`/api/apptasks/${taskId}/reply`));
      setView(v);
      const d = v.draft;
      if (d && d.author !== "app" && d.updatedAt > applied.current) {
        // エージェントの新しい案。書きかけが無ければそのまま入れる。書いている途中なら、押して反映してもらう
        if (!dirty.current || !text.trim()) {
          applied.current = d.updatedAt;
          dirty.current = false;
          setText(d.text);
          setFresh(null);
        } else setFresh(d);
      } else if (d && d.author === "app" && !dirty.current && !text) {
        // 別の端末で書きかけたもの
        applied.current = Math.max(applied.current, d.updatedAt);
        setText(d.text);
      }
    } catch (e) {
      setView((v) => v ?? { enabled: false, reason: e instanceof Error ? e.message : String(e), chat: null, messages: [], draft: null });
    }
    setLoading(false);
    // text は読むだけ（依存に入れると書くたびに取り直す）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  useEffect(() => {
    void load();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), POLL_MS);
    const vis = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", vis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [load]);

  // 新しいやり取りが来たら、いちばん下へ
  const lastId = pending.at(-1)?.id ?? view?.messages.at(-1)?.id ?? "";
  useEffect(() => {
    if (lastId !== last.current && list.current) list.current.scrollTop = list.current.scrollHeight;
    last.current = lastId;
  }, [lastId]);

  // 書きかけは、止まって 0.8 秒で預ける（別の端末でも続きから書ける）
  const edit = (v: string) => {
    setText(v);
    dirty.current = true;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      void fetch(`/api/apptasks/${taskId}/reply-draft`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: v }) }).catch(() => {});
    }, 800);
  };
  useEffect(() => () => void (saveTimer.current && clearTimeout(saveTimer.current)), []);

  const send = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      const r = await json<{ task: AppTask; events: AppTaskEvent[] }>(
        await fetch(`/api/apptasks/${taskId}/reply`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: t, done }) }),
      );
      setPending((p) => [...p, { id: `local-${Date.now()}`, sender: "", mine: true, text: t, at: new Date().toISOString(), type: "TEXT", replyTo: null, reactions: [] }]);
      setText("");
      dirty.current = false;
      applied.current = Date.now();
      setFresh(null);
      onSent(r);
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!view) return <div className="py-6 text-center text-[12.5px] text-mute">読み込み中…</div>;
  if (!view.enabled) return <div className="py-2 text-[12.5px] leading-relaxed text-mute">{view.reason ?? "このタスクからは返信できません"}</div>;

  const draftBy = view.draft && view.draft.author !== "app" && text.trim() && text === view.draft.text ? view.draft.author : null;
  // 送ったものが Beeper 側のやり取りに現れたら、仮の表示は外す
  const shown = [...view.messages, ...pending.filter((p) => !view.messages.some((m) => m.mine && m.text === plainText(p.text) && Date.parse(m.at) >= Date.parse(p.at) - 30_000))];
  const rows = buildRows(shown, view.kind === "group");
  const head = [view.network, view.title].filter(Boolean).join(" · ");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-none items-center justify-between gap-2 pb-1.5">
        <span className="min-w-0 flex-1 truncate text-[12px] text-mute">{head || "Beeper"}{view.kind === "group" ? "（グループ）" : ""}</span>
      <button
        role="switch"
        aria-checked={done}
        onClick={() => {
          setDone(!done);
          localStorage.setItem(DONE_KEY, !done ? "1" : "0");
        }}
        aria-label="送ったらこのタスクを完了にする"
        title="送ったらこのタスクを完了にする"
        className={`flex h-7 flex-none items-center gap-1 rounded-full px-2.5 text-[11.5px] ${done ? "bg-ink font-semibold text-paper" : "border border-line-2 text-ink-2 hover:bg-chip"}`}
      >
        <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={done ? "" : "opacity-40"}>
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
        送ったら完了
      </button>
        <button onClick={() => void load()} disabled={loading} aria-label="やり取りを更新" title="やり取りを更新" className="flex size-7 flex-none items-center justify-center rounded-full text-mute hover:bg-chip hover:text-ink disabled:opacity-50">
          <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={loading ? "animate-spin" : ""}>
            <path d="M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5" />
          </svg>
        </button>
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2" aria-label="これまでのやり取り">
        {rows.length === 0 && <div className="py-3 text-center text-[12.5px] text-mute">{view.error ?? "やり取りはまだありません"}</div>}
        {rows.map((r) =>
          r.kind === "day" ? (
            <div key={r.key} className="my-2 flex items-center gap-3 text-[11px] text-mute">
              <span className="h-px flex-1 bg-line" />
              {r.label}
              <span className="h-px flex-1 bg-line" />
            </div>
          ) : r.kind === "system" ? (
            <div key={r.key} className="my-1.5 px-6 text-center text-[11.5px] text-mute">
              {r.text}
            </div>
          ) : (
            <Bubble key={r.key} row={r} />
          ),
        )}
      </div>
      {view.error && view.messages.length > 0 && <div className="flex-none pb-1 text-[11.5px] text-mute">やり取りの更新に失敗: {view.error}</div>}
      {error && (
        <div role="alert" className="mb-2 flex-none rounded-lg bg-chip px-3 py-2 text-[12.5px] text-ink-2">
          {error}
        </div>
      )}
      {fresh && (
        <button
          onClick={() => {
            applied.current = fresh.updatedAt;
            dirty.current = false;
            setText(fresh.text);
            setFresh(null);
          }}
          className="mb-1.5 flex flex-none items-center gap-1.5 rounded-lg border border-line-2 px-3 py-1.5 text-left text-[12.5px] text-ink hover:border-ink"
        >
          <Author a={fresh.author} size={16} name />
          <span>が新しい返信案を入れました。押すと入力欄を置き換えます</span>
        </button>
      )}
      {draftBy && (
        <div className="flex-none pb-1 text-[11.5px] text-mute">
          <Author a={draftBy} size={14} name />
          <span> の返信案です。直してから送れます</span>
        </div>
      )}
      <div className="flex flex-none items-end gap-2">
        <textarea
          value={text}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            // Enter は改行（スマホで誤送信しない）。Ctrl／Cmd + Enter で送る
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          rows={Math.min(6, Math.max(2, text.split("\n").length))}
          placeholder="返信を書く"
          aria-label="返信を書く"
          className="min-h-10 min-w-0 flex-1 resize-none rounded-[20px] border border-line-2 bg-paper px-4 py-2 text-[14px] leading-snug text-ink outline-none placeholder:text-mute focus:border-ink"
        />
        <button onClick={() => void send()} disabled={!text.trim() || busy} aria-label="Beeper に送る" title="Beeper に送る" className="flex size-10 flex-none items-center justify-center rounded-full bg-ink text-paper disabled:bg-line-2">
          {busy ? (
            <span className="size-4 animate-spin rounded-full border-2 border-paper border-t-transparent" />
          ) : (
            <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 19V5M5 12l7-7 7 7" />
            </svg>
          )}
        </button>
      </div>
    </div>
  );
}

type MsgRow = Extract<ReturnType<typeof buildRows>[number], { kind: "msg" }>;

/** 本文。http(s) のリンクだけ押せる */
function Body({ text, mine }: { text: string; mine: boolean }) {
  return (
    <>
      {pieces(text).map((p, i) =>
        p.kind === "url" ? (
          <a key={i} href={p.value} target="_blank" rel="noopener noreferrer" className={`underline underline-offset-2 ${mine ? "" : "text-blue"}`}>
            {p.value}
          </a>
        ) : (
          <span key={i}>{p.value}</span>
        ),
      )}
    </>
  );
}

function Bubble({ row }: { row: MsgRow }) {
  const { m } = row;
  const label = typeLabel(m.type);
  return (
    <div className={`flex flex-col ${m.mine ? "items-end" : "items-start"} ${row.tightTop ? "mt-0.5" : "mt-2"}`}>
      {row.showName && m.sender && <span className="px-1 pb-0.5 text-[11px] text-mute">{m.sender}</span>}
      <div className={`max-w-[85%] break-words rounded-2xl px-3.5 py-2 text-[14px] leading-snug ${m.mine ? "rounded-br-md bg-ink text-paper" : "rounded-bl-md bg-paper text-ink shadow-sm"} ${m.reactions.length ? "mb-2.5" : ""} relative`}>
        {m.replyTo && (
          <div className={`mb-1.5 border-l-2 pl-2 text-[12px] leading-snug ${m.mine ? "border-paper/50 text-paper/75" : "border-line-2 text-mute"}`}>
            {m.replyTo.sender && <div className="font-semibold">{m.replyTo.sender}</div>}
            <div className="line-clamp-2 whitespace-pre-wrap">{m.replyTo.text || "返信"}</div>
          </div>
        )}
        {label && <div className={`text-[12.5px] ${m.text ? "mb-1" : ""} ${m.mine ? "text-paper/75" : "text-mute"}`}>［{label}］</div>}
        {m.text && (
          <div className="whitespace-pre-wrap">
            <Body text={m.text} mine={m.mine} />
          </div>
        )}
        {!m.text && !label && <span className="opacity-60">（本文なし）</span>}
        {m.reactions.length > 0 && (
          <div className={`absolute -bottom-3 flex gap-1 ${m.mine ? "right-2" : "left-2"}`}>
            {m.reactions.map((r, i) => (
              <span key={i} className={`flex h-5 items-center gap-0.5 rounded-full border bg-paper px-1.5 text-[12px] leading-none shadow-sm ${r.mine ? "border-ink" : "border-line-2"}`}>
                {r.key || <span className="text-[10.5px] text-ink-2">スタンプ</span>}
                {r.count > 1 && <span className="text-[10.5px] text-ink-2">{r.count}</span>}
              </span>
            ))}
          </div>
        )}
      </div>
      {row.showTime && <span className="px-1 pt-0.5 text-[10.5px] text-mute">{hm(m.at)}</span>}
    </div>
  );
}
