// タスクの chat カードの中身。新しい連絡（いまは Beeper）への返信。
// 上に相手とのやり取り、下に入力欄。エージェントが MCP（reply_draft）で入れた案は、入力欄にそのまま入る。
// 送るのは、ここの「送る」を押したときだけ（押した端末が持っている文を送る）。エージェントには送る道が無い。
import { useCallback, useEffect, useRef, useState } from "react";
import type { AppTask, AppTaskEvent } from "../shared/types";
import { Author } from "./author";
import { json } from "./memo-light";
import { mediaKind, plainText, typeLabel, type ReplyAttachment, type ReplyMessage } from "../shared/beeper-chat";
import { loadReplyInput, saveReplyInput } from "./draft-store";
import { useAutoGrow } from "./autogrow";
import { toast } from "./touch";
import { usePhotoPress } from "./photo-menu";
import { imageFiles, photoName, postAttachment, shrinkImage } from "./attach";
import { QUICK_REACTIONS, applyReaction, buildRows, hm, initialOf, mailDate, parseAddress, pieces } from "./reply-view";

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
  from?: string;
  to?: string;
  network?: string;
  kind?: string;
  messages: ReplyMessage[];
  error?: string;
  draft: Draft | null;
}

const DONE_KEY = "inkvault-reply-done";
const POLL_MS = 15_000;

/** メールの返信に付けた写真（入れておいた写真の id と、見せる URL） */
interface MailPhoto {
  id: string;
  url: string;
  name: string;
}
const MAIL_PHOTOS = 3;

export function TaskReply({ taskId, onSent }: { taskId: number; onSent: (r: { task: AppTask; events: AppTaskEvent[] }) => void }) {
  const [view, setView] = useState<View | null>(null);
  // 書きかけは、画面を離れても残す（このタスクを開き直したら、続きから）
  const kept = useRef(loadReplyInput(taskId));
  const [text, setTextRaw] = useState(kept.current);
  const setText = (v: string) => {
    setTextRaw(v);
    saveReplyInput(taskId, v);
  };
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(inputRef, text, 2, 6);
  const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState(() => (typeof localStorage === "undefined" ? true : localStorage.getItem(DONE_KEY) !== "0"));
  /** 入力欄に入れた最新の案の時刻（エージェントの案だけ数える）と、オーナーが手を入れたか */
  const applied = useRef(0);
  const dirty = useRef(!!kept.current);
  const [fresh, setFresh] = useState<Draft | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 送ったばかりで、まだ Beeper 側のやり取りに現れていない自分の発言 */
  const [pending, setPending] = useState<ReplyMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const last = useRef("");
  /** 押したばかりのリアクション。読み直して Beeper 側に現れるまで、先に表示へ当てる */
  const [reacts, setReacts] = useState<{ msgId: string; emoji: string; on: boolean }[]>([]);
  /** リアクションを選ぶ帯を出している発言 */
  const [picking, setPicking] = useState<string | null>(null);
  /** 長押しで選んだ、返信先の発言 */
  const [replying, setReplying] = useState<{ id: string; sender: string; text: string } | null>(null);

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

  const react = async (msgId: string, emoji: string, on: boolean) => {
    setPicking(null);
    setError(null);
    setReacts((r) => [...r, { msgId, emoji, on }]);
    try {
      const r = await fetch(`/api/apptasks/${taskId}/react`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ msgId, emoji, on, done }) });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(j.error ?? `リアクションを送れませんでした（${r.status}）`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    // 読み直したあとは Beeper の実際の状態に任せる（失敗したときも、先に当てた分は外す）
    setReacts((r) => r.filter((x) => !(x.msgId === msgId && x.emoji === emoji && x.on === on)));
  };

  /** 送れなかった発言（再送か、入力欄に戻すかを選んでもらう） */
  const [failed, setFailed] = useState<{ id: string; text: string; replyTo: string | null; done: boolean; error: string; photos?: MailPhoto[] }[]>([]);
  /** 送る順を守るための列（前の送信が終わってから次を送る） */
  const chain = useRef<Promise<void>>(Promise.resolve());
  const latestRef = useRef({ onSent, load });
  latestRef.current = { onSent, load };

  /** 裏で送る。入力欄はすぐ空け、仮の発言を出す。届かなかったときは通知して、完了にもしない（サーバーは送れたときだけ完了にする） */
  const deliver = (item: { id: string; text: string; replyTo: string | null; done: boolean; photos?: MailPhoto[] }) => {
    chain.current = chain.current.then(async () => {
      try {
        const r = await json<{ task: AppTask; events: AppTaskEvent[] }>(
          await fetch(`/api/apptasks/${taskId}/reply`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: item.text, done: item.done, ...(item.replyTo ? { replyTo: item.replyTo } : {}), ...(item.photos?.length ? { photos: item.photos.map((p) => p.id) } : {}) }) }),
        );
        latestRef.current.onSent(r);
        void latestRef.current.load();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // 仮の発言を外して、送れなかった一覧へ。この画面を離れていても通知は出る
        setPending((p) => p.filter((x) => x.id !== item.id));
        setFailed((f) => [...f, { ...item, error: msg }]);
        toast(`返信を送れませんでした: ${msg}`, "error");
      }
    });
  };

  const fileRef = useRef<HTMLInputElement>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  /** メールの返信に付ける写真（3枚まで。入れておいて、送るときに一緒に出る） */
  const [mailPhotos, setMailPhotos] = useState<MailPhoto[]>([]);
  const addMailPhotos = async (fs: File[]) => {
    if (!fs.length || photoBusy) return;
    const room = MAIL_PHOTOS - mailPhotos.length;
    if (room <= 0) {
      toast(`写真は ${MAIL_PHOTOS} 枚までです`, "error");
      return;
    }
    setPhotoBusy(true);
    setError(null);
    try {
      for (const f of fs.slice(0, room)) {
        const blob = await shrinkImage(f);
        const a = await postAttachment(blob, "mail", String(taskId), photoName(f));
        setMailPhotos((p) => [...p, { id: a.id, url: a.url, name: photoName(f) }]);
      }
      if (fs.length > room) toast(`写真は ${MAIL_PHOTOS} 枚までなので、${room} 枚だけ付けました`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      toast(`写真を付けられませんでした: ${msg}`, "error");
    } finally {
      setPhotoBusy(false);
    }
  };
  /** 写真を縮めて、そのまま Beeper に送る（入力欄の文があれば添える）。送れなければ通知して、文は入力欄に残す */
  const sendPhotos = async (fs: File[]) => {
    if (!fs.length || photoBusy) return;
    setPhotoBusy(true);
    setError(null);
    const caption = text.trim();
    const rep = replying;
    let first = true;
    try {
      for (const f of fs) {
        const blob = await shrinkImage(f);
        const q = new URLSearchParams({ name: photoName(f) });
        if (first && caption) q.set("caption", caption);
        if (first && rep) q.set("replyTo", rep.id);
        const r = await json<{ task: AppTask; events: AppTaskEvent[] }>(await fetch(`/api/apptasks/${taskId}/reply-photo?${q}`, { method: "POST", body: blob }));
        if (first && caption) {
          setText("");
          dirty.current = false;
          setReplying(null);
        }
        first = false;
        onSent(r);
      }
      toast(fs.length > 1 ? `写真を ${fs.length} 枚送りました` : "写真を送りました");
      void load();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      toast(`写真を送れませんでした: ${msg}`, "error");
    } finally {
      setPhotoBusy(false);
    }
  };

  const send = () => {
    const t = text.trim();
    if (!t) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    setError(null);
    const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const rep = replying;
    const photos = mailPhotos;
    setPending((p) => [...p, { id, sender: "", mine: true, text: photos.length ? `${t}\n（写真 ${photos.length} 枚付き）` : t, at: new Date().toISOString(), type: "TEXT", replyTo: rep, reactions: [], attachments: [] }]);
    setMailPhotos([]);
    setReplying(null);
    setText("");
    dirty.current = false;
    applied.current = Date.now();
    setFresh(null);
    deliver({ id, text: t, replyTo: rep?.id ?? null, done, photos });
  };

  const retry = (f: (typeof failed)[number]) => {
    setFailed((x) => x.filter((y) => y.id !== f.id));
    setPending((p) => [...p, { id: f.id, sender: "", mine: true, text: f.photos?.length ? `${f.text}\n（写真 ${f.photos.length} 枚付き）` : f.text, at: new Date().toISOString(), type: "TEXT", replyTo: null, reactions: [], attachments: [] }]);
    deliver(f);
  };
  const restore = (f: (typeof failed)[number]) => {
    setFailed((x) => x.filter((y) => y.id !== f.id));
    if (f.photos?.length) setMailPhotos(f.photos);
    setText(text.trim() ? `${text}\n${f.text}` : f.text);
    dirty.current = true;
  };

  if (!view) return <div className="py-6 text-center text-[12.5px] text-mute">読み込み中…</div>;
  if (!view.enabled) return <div className="py-2 text-[12.5px] leading-relaxed text-mute">{view.reason ?? "このタスクからは返信できません"}</div>;

  const draftBy = view.draft && view.draft.author !== "app" && text.trim() && text === view.draft.text ? view.draft.author : null;
  // 送ったものが Beeper 側のやり取りに現れたら、仮の表示は外す
  const withReacts = reacts.reduce((ms, x) => applyReaction(ms, x.msgId, x.emoji, x.on), view.messages);
  const shown = [...withReacts, ...pending.filter((p) => !view.messages.some((m) => m.mine && m.text === plainText(p.text) && Date.parse(m.at) >= Date.parse(p.at) - 30_000))];
  const rows = buildRows(shown, view.kind === "group");
  const head = [view.network, view.title].filter(Boolean).join(" · ");
  const sendTo = view.network?.startsWith("メール") ? "メール" : "Beeper";
  const isMail = sendTo === "メール";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-none items-center justify-between gap-2 pb-1.5">
        <span className="min-w-0 flex-1 truncate text-[12px] text-mute">{isMail ? (view.network ?? "メール") : head || "返信"}{view.kind === "group" ? "（グループ）" : ""}</span>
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
        {isMail && rows.length > 0 && <MailPane subject={view.title ?? ""} from={view.from ?? ""} to={view.to ?? ""} rows={shown} />}
        {!isMail && rows.map((r) =>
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
            <Bubble key={r.key} row={r} taskId={taskId} canReact={sendTo === "Beeper"} onDouble={(id, on) => void react(id, DOUBLE_TAP, on)} onReply={(m) => setReplying({ id: m.id, sender: m.mine ? "自分" : m.sender, text: (m.text || (typeLabel(m.type) ? `［${typeLabel(m.type)}］` : "")).slice(0, 80) })} picking={picking === r.m.id} onPick={() => setPicking((p) => (p === r.m.id ? null : r.m.id))} onReact={react} />
          ),
        )}
      </div>
      {view.error && view.messages.length > 0 && <div className="flex-none pb-1 text-[11.5px] text-mute">やり取りの更新に失敗: {view.error}</div>}
      {failed.map((f) => (
        <div key={f.id} role="alert" className="mb-2 flex-none rounded-lg border border-orange bg-orange-soft px-3 py-2 text-[12.5px] text-orange-ink">
          <div className="font-semibold">送れませんでした（タスクは完了にしていません）</div>
          <div className="line-clamp-2 whitespace-pre-wrap break-words">{f.text}</div>
          <div className="text-[11.5px] opacity-80">{f.error}</div>
          <div className="mt-1 flex gap-3">
            <button onClick={() => retry(f)} className="min-h-8 font-semibold underline">もう一度送る</button>
            <button onClick={() => restore(f)} className="min-h-8 underline">入力欄に戻す</button>
          </div>
        </div>
      ))}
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
      {replying && (
        <div className="mb-1.5 flex flex-none items-center gap-2 rounded-lg border-l-2 border-ink bg-chip px-2.5 py-1.5 text-[12px]" aria-label="返信先">
          <div className="min-w-0 flex-1">
            <div className="truncate font-semibold text-ink">{replying.sender ? `${replying.sender} に返信` : "返信"}</div>
            <div className="line-clamp-1 text-mute">{replying.text || "（本文なし）"}</div>
          </div>
          <button type="button" onClick={() => setReplying(null)} aria-label="返信先をやめる" className="flex size-7 flex-none items-center justify-center rounded-full text-mute hover:bg-paper hover:text-ink">
            ×
          </button>
        </div>
      )}
      {isMail && mailPhotos.length > 0 && (
        <div className="flex flex-none items-center gap-2 overflow-x-auto pb-1" aria-label="付ける写真">
          {mailPhotos.map((p) => (
            <div key={p.id} className="relative flex-none">
              <img src={p.url} alt={p.name} className="size-14 rounded-lg border border-line-2 object-cover" />
              <button type="button" aria-label={`写真を外す: ${p.name}`} className="absolute -right-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full bg-ink text-[12px] leading-none text-paper" onClick={() => setMailPhotos((x) => x.filter((y) => y.id !== p.id))}>×</button>
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-none items-end gap-2">
        {(
          <>
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { const fs = imageFiles(e.target.files); e.target.value = ""; void (isMail ? addMailPhotos(fs) : sendPhotos(fs)); }} />
            <button onClick={() => fileRef.current?.click()} disabled={photoBusy || (isMail && mailPhotos.length >= MAIL_PHOTOS)} aria-label={isMail ? "写真を付ける" : "写真を送る"} title={isMail ? `写真を付ける（${MAIL_PHOTOS} 枚まで。送信のときに一緒に出ます）` : "写真を送る（撮る・選ぶ。入力欄の文は添えます）"} className="flex size-10 flex-none items-center justify-center rounded-full border border-line-2 text-ink-2 hover:border-ink disabled:opacity-50">
              {photoBusy ? <span className="size-4 animate-spin rounded-full border-2 border-line-2 border-t-ink" /> : (
                <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 8h3l1.5-2h7L17 8h3v11H4z" />
                  <circle cx="12" cy="13" r="3.2" />
                </svg>
              )}
            </button>
          </>
        )}
        <textarea
          ref={inputRef}
          value={text}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            // Enter は改行（スマホで誤送信しない）。Ctrl／Cmd + Enter で送る
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          rows={2}
          placeholder={isMail ? "返信を書く（元の差出人へ、このアカウントから送ります）" : "返信を書く"}
          aria-label="返信を書く"
          className={`min-h-10 min-w-0 flex-1 resize-none overflow-hidden ${isMail ? "rounded-lg" : "rounded-[20px]"} border border-line-2 bg-paper px-4 py-2 text-[14px] leading-snug text-ink outline-none placeholder:text-mute focus:border-ink`}
        />
        <button onClick={() => void send()} disabled={!text.trim()} aria-label={`${sendTo}に送る`} title={`${sendTo}に送る`} className={`flex flex-none items-center justify-center bg-ink text-paper disabled:bg-line-2 ${isMail ? "h-10 gap-1.5 rounded-lg px-3.5 text-[13px] font-semibold" : "size-10 rounded-full"}`}>
          <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 19V5M5 12l7-7 7 7" />
          </svg>
          {isMail && "送信"}
        </button>
      </div>
    </div>
  );
}

/** メールの見た目: 件名・差出人（丸い頭文字・名前・アドレス）・宛先・日時のヘッダーと、紙のような本文。返信（自分が送ったもの）は色を変えて下に続く */
function MailPane({ subject, from, to, rows }: { subject: string; from: string; to: string; rows: ReplyMessage[] }) {
  const [more, setMore] = useState(false);
  return (
    <article className="gh-mail flex flex-col gap-2 pb-1" aria-label="メール">
      {subject && <h3 className="m-0 text-[15px] font-bold leading-snug text-ink">{subject}</h3>}
      {rows.map((m, i) => {
        const who = m.mine ? { name: "自分", addr: "" } : parseAddress(m.sender || from);
        const first = i === 0;
        return (
          <section key={m.id} className={`rounded-lg border ${m.mine ? "border-line-2 bg-chip/50" : "border-line bg-paper"}`}>
            <header className="flex items-start gap-2.5 px-3 pb-1.5 pt-2.5">
              <span aria-hidden="true" className={`flex size-7 flex-none items-center justify-center rounded-full text-[12px] font-bold ${m.mine ? "bg-ink text-paper" : "bg-chip text-ink-2"}`}>
                {m.mine ? "自" : initialOf(m.sender || from)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-semibold text-ink">{who.name || who.addr || "（差出人なし）"}</span>
                {who.name && who.addr && <span className="block truncate text-[11px] text-mute">{who.addr}</span>}
                {first && to && (
                  <button type="button" onClick={() => setMore((x) => !x)} aria-expanded={more} className="mt-0.5 flex max-w-full items-center gap-1 text-[11px] text-mute hover:text-ink">
                    <span className="truncate">宛先: {more ? to : parseAddress(to.split(",")[0]).name || parseAddress(to.split(",")[0]).addr}</span>
                    <span aria-hidden="true">{more ? "▴" : "▾"}</span>
                  </button>
                )}
              </span>
              {m.at && <time dateTime={m.at} className="flex-none pt-0.5 text-[10.5px] text-mute">{mailDate(m.at)}</time>}
            </header>
            <div className="whitespace-pre-wrap break-words gh-mail-body border-t border-line px-3 py-2.5 text-[12.5px] leading-[1.6] text-ink">
              <Body text={m.text || "（本文なし）"} mine={false} />
            </div>
          </section>
        );
      })}
    </article>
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

const mediaUrl = (taskId: number, msgId: string, idx: number) => `/api/apptasks/${taskId}/media/${encodeURIComponent(msgId)}/${idx}`;
const sizeLabel = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : n >= 1024 ? `${Math.round(n / 1024)}KB` : n ? `${n}B` : "");

/** 添付1つ。画像・動画・音声はその場で、それ以外はファイルとして。読めなければ種類名に戻す */
function Attachment({ a, src, mine }: { a: ReplyAttachment; src: string; mine: boolean }) {
  const [bad, setBad] = useState(false);
  const press = usePhotoPress(src, a.name || "photo");
  const kind = mediaKind(a);
  const name = a.name || "ファイル";
  const file = (
    <a href={src} download={a.name || undefined} target="_blank" rel="noopener noreferrer" className={`flex max-w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] ${mine ? "bg-paper/15" : "bg-chip"}`}>
      <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="flex-none">
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5" />
      </svg>
      <span className="min-w-0 truncate">{name}</span>
      {a.bytes > 0 && <span className="flex-none opacity-70">{sizeLabel(a.bytes)}</span>}
    </a>
  );
  if (bad || kind === "file") return bad && kind !== "file" ? <div className="text-[12.5px] opacity-70">［{kind === "image" ? "画像" : kind === "video" ? "動画" : "音声"}を読み込めません］ {file}</div> : file;
  // 縦横が分かるものは、読み込む前に場所を取る（読み込みで画面がずれない）
  const box = a.width > 0 && a.height > 0 ? { aspectRatio: `${a.width} / ${a.height}` } : undefined;
  if (kind === "image")
    return (
      // 長押し（PC は右クリック）でダウンロードのメニュー。押すだけなら今までどおり大きく開く
      <a href={src} target="_blank" rel="noopener noreferrer" className="block select-none [-webkit-touch-callout:none]" {...press}>
        <img src={src} alt={a.name || "画像"} draggable={false} loading="lazy" decoding="async" onError={() => setBad(true)} style={box} className={`block rounded-lg object-contain ${a.sticker ? "max-h-[150px] max-w-[150px]" : "max-h-[320px] max-w-[240px]"}`} />
      </a>
    );
  if (kind === "video") return <video src={src} controls preload="metadata" playsInline onError={() => setBad(true)} style={box} className="block max-h-[320px] max-w-[240px] rounded-lg bg-ink" />;
  return <audio src={src} controls preload="none" onError={() => setBad(true)} className="block h-10 max-w-[240px]" />;
}

/** ダブルタップで付けるリアクション（もう一度ダブルタップで外れる） */
const DOUBLE_TAP = "👍";
/** 長押しとみなす時間（ms）／ダブルタップの間隔（ms）／動いたとみなす距離（px） */
const LONG_MS = 450;
const DOUBLE_MS = 320;
const SLOP = 10;

function Bubble({ row, taskId, canReact, onDouble, onReply, picking, onPick, onReact }: { row: MsgRow; taskId: number; canReact: boolean; onDouble: (msgId: string, on: boolean) => void; onReply: (m: ReplyMessage) => void; picking: boolean; onPick: () => void; onReact: (msgId: string, emoji: string, on: boolean) => void }) {
  const { m } = row;
  const shownMedia = m.attachments.length > 0;
  const label = shownMedia ? "" : typeLabel(m.type);
  // スタンプだけの発言は、吹き出しの色をつけない
  const bare = shownMedia && !m.text && !m.replyTo && m.attachments.every((a) => a.sticker);
  // 吹き出しのジェスチャ: ダブルタップ＝👍を付ける／外す、長押し＝この発言に返信（仮の発言には効かない）。ボタン・リンクの上は除く
  const usable = !m.id.startsWith("local-");
  const press = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout>; long: boolean } | null>(null);
  const lastTap = useRef({ t: 0, x: 0, y: 0 });
  const clearPress = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };
  const gesture = usable
    ? {
        onPointerDown: (e: React.PointerEvent) => {
          if ((e.target as HTMLElement).closest("button,a,video,audio")) return;
          clearPress();
          const x = e.clientX;
          const y = e.clientY;
          const g = { x, y, long: false, timer: setTimeout(() => {
            g.long = true;
            navigator.vibrate?.(12);
            onReply(m);
          }, LONG_MS) };
          press.current = g;
        },
        onPointerMove: (e: React.PointerEvent) => {
          const g = press.current;
          if (g && Math.hypot(e.clientX - g.x, e.clientY - g.y) > SLOP) clearPress();
        },
        onPointerUp: (e: React.PointerEvent) => {
          const g = press.current;
          if (!g) return;
          clearPress();
          if (g.long) return; // 長押しは返信になった。ダブルタップには数えない
          const now = Date.now();
          const l = lastTap.current;
          if (canReact && now - l.t < DOUBLE_MS && Math.hypot(e.clientX - l.x, e.clientY - l.y) < 30) {
            lastTap.current = { t: 0, x: 0, y: 0 };
            onDouble(m.id, !m.reactions.some((r) => r.key === DOUBLE_TAP && r.mine));
          } else lastTap.current = { t: now, x: e.clientX, y: e.clientY };
        },
        onPointerCancel: clearPress,
        // 長押しで出るメニュー・選択を止める（返信に使うので）
        onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
      }
    : {};
  return (
    <div className={`flex flex-col ${m.mine ? "items-end" : "items-start"} ${row.tightTop ? "mt-0.5" : "mt-2"}`}>
      {row.showName && m.sender && <span className="px-1 pb-0.5 text-[11px] text-mute">{m.sender}</span>}
      <div {...gesture} className={`${usable ? "touch-manipulation select-none [-webkit-touch-callout:none] " : ""}max-w-[85%] break-words rounded-2xl px-3.5 py-2 text-[14px] leading-snug ${bare ? "bg-transparent text-ink" : m.mine ? "rounded-br-md bg-ink text-paper" : "rounded-bl-md bg-paper text-ink shadow-sm"} ${m.reactions.length ? "mb-2.5" : ""} relative`}>
        {m.replyTo && (
          <div className={`mb-1.5 border-l-2 pl-2 text-[12px] leading-snug ${m.mine ? "border-paper/50 text-paper/75" : "border-line-2 text-mute"}`}>
            {m.replyTo.sender && <div className="font-semibold">{m.replyTo.sender}</div>}
            <div className="line-clamp-2 whitespace-pre-wrap">{m.replyTo.text || "返信"}</div>
          </div>
        )}
        {shownMedia && (
          <div className={`flex flex-col gap-1.5 ${m.text ? "mb-1.5" : ""} ${m.mine ? "items-end" : "items-start"}`}>
            {m.attachments.map((a) => (
              <Attachment key={a.idx} a={a} src={mediaUrl(taskId, m.id, a.idx)} mine={m.mine} />
            ))}
          </div>
        )}
        {label && <div className={`text-[12.5px] ${m.text ? "mb-1" : ""} ${m.mine ? "text-paper/75" : "text-mute"}`}>［{label}］</div>}
        {m.text && (
          <div className="whitespace-pre-wrap">
            <Body text={m.text} mine={m.mine} />
          </div>
        )}
        {!m.text && !label && !shownMedia && <span className="opacity-60">（本文なし）</span>}
        {m.reactions.length > 0 && (
          <div className={`absolute -bottom-3 flex gap-1 ${m.mine ? "right-2" : "left-2"}`}>
            {m.reactions.map((r, i) => (
              // 絵文字のものは押して付ける／外す（画像のスタンプは、文字にできないので押せない）
              <button
                key={i}
                type="button"
                disabled={!r.key || m.id.startsWith("local-")}
                onClick={() => onReact(m.id, r.key, !r.mine)}
                aria-pressed={r.mine}
                aria-label={r.key ? `${r.key} ${r.mine ? "を外す" : "を付ける"}` : "スタンプ"}
                className={`flex h-5 items-center gap-0.5 rounded-full border bg-paper px-1.5 text-[12px] leading-none shadow-sm disabled:cursor-default ${r.mine ? "border-ink" : "border-line-2"}`}
              >
                {r.key || <span className="text-[10.5px] text-ink-2">スタンプ</span>}
                {r.count > 1 && <span className="text-[10.5px] text-ink-2">{r.count}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
      {row.showTime && <span className="px-1 pt-0.5 text-[10.5px] text-mute">{hm(m.at)}</span>}
      {/* リアクションを付ける（自分の発言・送ったばかりの仮の発言にはしない。付けた先の絵文字は、上のチップを押して外す） */}
      {canReact && !m.mine && !m.id.startsWith("local-") && (
        <div className={`${m.reactions.length ? "mt-3" : "mt-0.5"} flex items-center ${m.mine ? "justify-end" : ""}`}>
          {picking ? (
            <div role="group" aria-label="リアクションを選ぶ" className="flex items-center gap-0.5 rounded-full border border-line-2 bg-paper px-1 py-0.5 shadow-sm">
              {QUICK_REACTIONS.map((e) => {
                const mine = m.reactions.some((r) => r.key === e && r.mine);
                return (
                  <button key={e} type="button" onClick={() => onReact(m.id, e, !mine)} aria-label={`${e}${mine ? "を外す" : "を付ける"}`} aria-pressed={mine} className={`flex size-8 items-center justify-center rounded-full text-[18px] leading-none hover:bg-chip ${mine ? "bg-chip" : ""}`}>
                    {e}
                  </button>
                );
              })}
            </div>
          ) : (
            <button type="button" onClick={onPick} aria-label="リアクションを付ける" title="リアクションを付ける" className="flex h-6 items-center rounded-full px-2 text-[11px] text-mute hover:bg-chip hover:text-ink">
              ☺ +
            </button>
          )}
        </div>
      )}
    </div>
  );
}
