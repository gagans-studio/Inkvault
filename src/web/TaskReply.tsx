// タスクの chat カードの中身。新しい連絡（いまは Beeper）への返信。
// 上に相手とのやり取り、下に入力欄。エージェントが MCP（reply_draft）で入れた案は、入力欄にそのまま入る。
// 送るのは、ここの「送る」を押したときだけ（押した端末が持っている文を送る）。エージェントには送る道が無い。
import { useCallback, useEffect, useRef, useState } from "react";
import type { AppTask, AppTaskEvent } from "../shared/types";
import { Author } from "./author";
import { json } from "./memo-light";

interface Msg {
  id: string;
  sender: string;
  mine: boolean;
  text: string;
  at: string;
  type: string;
}
interface Draft {
  text: string;
  author: string;
  updatedAt: number;
}
interface View {
  enabled: boolean;
  reason?: string;
  chat: string | null;
  messages: Msg[];
  error?: string;
  draft: Draft | null;
}

const DONE_KEY = "inkvault-reply-done";
const POLL_MS = 15_000;

/** 時刻の短い表示（今日なら時刻、それ以外は月/日 時刻） */
export function shortTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  return d.toDateString() === now.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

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
  const list = useRef<HTMLDivElement>(null);
  const last = useRef("");

  const load = useCallback(async () => {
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
  const lastId = view?.messages.at(-1)?.id ?? "";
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
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={list} className="min-h-0 flex-1 space-y-1.5 overflow-y-auto overscroll-contain pb-2" aria-label="これまでのやり取り">
        {view.messages.length === 0 && <div className="py-3 text-center text-[12.5px] text-mute">{view.error ?? "やり取りはまだ読み込めていません"}</div>}
        {view.messages.map((m) => (
          <div key={m.id} className={`flex flex-col ${m.mine ? "items-end" : "items-start"}`}>
            {!m.mine && m.sender && <span className="px-1 text-[11px] text-mute">{m.sender}</span>}
            <div className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-[14px] leading-snug ${m.mine ? "rounded-br-md bg-ink text-paper" : "rounded-bl-md bg-paper text-ink shadow-sm"}`}>
              {m.text || <span className="opacity-60">［{m.type === "TEXT" ? "本文なし" : m.type}］</span>}
            </div>
            <span className="px-1 text-[10.5px] text-mute">{shortTime(m.at)}</span>
          </div>
        ))}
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
      <label className="mt-1.5 flex flex-none items-center gap-2 text-[12px] text-mute">
        <input
          type="checkbox"
          checked={done}
          onChange={(e) => {
            setDone(e.target.checked);
            localStorage.setItem(DONE_KEY, e.target.checked ? "1" : "0");
          }}
        />
        送ったらこのタスクを完了にする
      </label>
    </div>
  );
}
