// タスクの chat カードの中身。タスクごとに、Hermes のエージェントと会話する（普通のチャットの形）。
// 考え中（thinking）・道具の呼び出し（引数と結果）・承認・本文を、流れるまま見せる。
// 相手は、上のボタンを押して選ぶ。
import { lastAgent, lastSession, rememberAgent, rememberSession } from "./chat-last";
import { loadChatInput, saveChatInput } from "./draft-store";
import { useAutoGrow } from "./autogrow";
import { useCallback, useEffect, useRef, useState } from "react";
import { FREE_CHAT_ID, joinChatAgent } from "../shared/task-chat";
import { applyChatEvent, isRunning, markApproval, toolSummary, type ChatApproval, type ChatEvent, type ChatItem, type ChatTool } from "../shared/task-chat";
import { AgentFace, AgentRole, Author } from "./author";
import { ChoiceContext, RichText } from "./markdown";
import { json } from "./memo-light";
import { toast } from "./touch";
import { Sheet, SheetCard } from "./sheet";
import { ago } from "./ui";
import { imageFiles, uploadImage } from "./attach";
import { WithPhotos, plainPhotos } from "./chat-photos";

type Agent = { id: string; name: string };

const CHOICE_LABEL: Record<string, string> = { once: "今回だけ許可", session: "この会話の間は許可", always: "いつも許可", deny: "許可しない" };

const pretty = (v: unknown, max = 4000) => {
  const s = typeof v === "string" ? v : JSON.stringify(v, null, 2) ?? "";
  return s.length > max ? `${s.slice(0, max)}\n…（${s.length - max} 字省略）` : s;
};

/** 履歴（過去の会話の一覧）から開く会話の場所 */
export interface ChatOpen {
  taskId: number;
  agent: string;
  n: number;
}

/**
 * onOpenHistory を渡すと「Agent の画面」の形になる: 会話の番号（#1 #2…）は出さず、リストのボタンで
 * 過去の会話（タスクの agent 付箋で開いたものも含む）の一覧を開き、選んで続きを話せる。
 * initial は、履歴から開いた会話（相手と番号）。
 */
export function TaskChat({ taskId, creator, onOpenHistory, initial }: { taskId: number; creator?: string; onOpenHistory?: (o: ChatOpen) => void; initial?: { agent: string; n: number } }) {
  const agentScreen = !!onOpenHistory;
  const [history, setHistory] = useState(false);
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [agent, setAgent] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  /** 会話（セッション）の数と、いま見ている番号。相手を替えるたびに読み直す */
  const [count, setCount] = useState(1);
  const [session, setSession] = useState(1);
  const [newErr, setNewErr] = useState("");

  useEffect(() => {
    if (!agent) return;
    let dead = false;
    fetch(`/api/task-chat/${taskId}/${agent}/sessions`)
      .then((r) => json<{ count: number }>(r))
      .then((x) => {
        if (dead) return;
        setCount(x.count);
        // 履歴から開いた会話はその番号で。そうでなければ前回の番号
        setSession(initial && initial.agent === agent && initial.n <= x.count ? initial.n : lastSession(localStorage, taskId, agent, x.count));
      })
      .catch(() => {
        if (dead) return;
        setCount(1);
        setSession(1);
      });
    return () => {
      dead = true;
    };
  }, [taskId, agent]);

  const startNew = async () => {
    if (!agent) return;
    setNewErr("");
    try {
      const x = await json<{ count: number; n: number }>(await fetch(`/api/task-chat/${taskId}/${agent}/sessions`, { method: "POST" }));
      setCount(x.count);
      setSession(x.n);
      rememberSession(localStorage, taskId, agent, x.n);
    } catch (e) {
      setNewErr(e instanceof Error ? e.message : "新規セッションを始められませんでした");
    }
  };

  useEffect(() => {
    fetch("/api/task-chat/agents")
      .then((r) => json<{ enabled: boolean; agents: Agent[] }>(r))
      .then((x) => {
        setEnabled(x.enabled);
        setAgents(x.agents);
        const pick = initial && x.agents.some((a) => a.id === initial.agent) ? initial.agent : lastAgent(localStorage, taskId, x.agents.map((a) => a.id), creator);
        setAgent(pick ?? null);
        // このタスクでも全体でも前回の相手が無ければ、選んでもらう
        setPicking(!pick);
      })
      .catch(() => setAgents([]));
    // creator は最初の相手を決めるだけ（あとで変わっても開き直さない）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId]);

  if (agents === null) return <div className="py-6 text-center text-[12.5px] text-mute">読み込み中…</div>;
  if (!enabled || agents.length === 0)
    return <div className="py-2 text-[12.5px] leading-relaxed text-mute">エージェントと話すには、サーバーに Hermes の鍵を設定してください（mica は INKVAULT_HERMES_KEY、ほかは INKVAULT_HERMES_KEY_名前。値は各プロファイルの API_SERVER_KEY）。</div>;

  const current = agents.find((a) => a.id === agent) ?? null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-none items-center gap-2 pb-2">
        <button
          onClick={() => setPicking((p) => !p)}
          aria-haspopup="listbox"
          aria-expanded={picking}
          aria-label={current ? `話す相手: ${current.name || current.id}。押して変える` : "相手を選ぶ"}
          className={`group relative flex min-h-12 min-w-0 max-w-full items-center gap-3 overflow-hidden rounded-2xl border py-1.5 pl-1.5 pr-3 text-left transition-colors ${picking ? "border-ink bg-ink text-paper" : "border-line-2 bg-paper text-ink hover:border-ink"}`}
        >
          {current ? (
            <>
              {/* 顔を大きく、名前を太く大きく、役割は小さな大文字で添える（タイポグラフィック） */}
              <AgentFace id={current.id} size={40} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-[17px] font-extrabold leading-none tracking-tight">{current.name || current.id}</span>
                <AgentRole id={current.id} on={picking} />
              </span>
            </>
          ) : (
            <span className="px-2 text-[14px] font-bold">相手を選ぶ</span>
          )}
          <span className={`ml-1 flex size-6 flex-none items-center justify-center rounded-full border ${picking ? "border-paper/40" : "border-line-2"}`}>
            <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`transition-transform ${picking ? "rotate-180" : ""}`}>
              <path d="M6 9l6 6 6-6" />
            </svg>
          </span>
        </button>
      {!picking && current && (
      <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
        {agentScreen ? (
          <>
            <button type="button" aria-label="新規セッション（新しい会話を始める）" onClick={() => void startNew()} className="h-7 flex-none whitespace-nowrap rounded-full border border-dashed border-line-2 px-2.5 text-[12px] text-ink-2 hover:bg-chip">
              ＋ 新規
            </button>
            <button type="button" aria-label="過去の会話の一覧" aria-haspopup="dialog" onClick={() => setHistory(true)} className="flex size-8 flex-none items-center justify-center rounded-full border border-line text-ink-2 hover:bg-chip">
              <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
              </svg>
            </button>
          </>
        ) : (
          <SessionChips count={count} session={session} onPick={(n) => { setSession(n); rememberSession(localStorage, taskId, current.id, n); }} onNew={() => void startNew()} />
        )}
        {newErr && <span role="alert" className="text-[12px] text-orange">{newErr}</span>}
      </div>
      )}
      </div>
      {picking || !current ? (
        <ul role="listbox" aria-label="話す相手" className="m-0 flex min-h-0 flex-1 list-none flex-col gap-1.5 overflow-y-auto p-0">
          {agents.map((a) => (
            <li key={a.id} role="option" aria-selected={a.id === agent}>
              <button
                onClick={() => {
                  setAgent(a.id);
                  setPicking(false);
                  rememberAgent(localStorage, taskId, a.id);
                }}
                className={`flex min-h-11 w-full items-center gap-2.5 rounded-xl border px-3 text-left text-[13.5px] ${a.id === agent ? "border-ink font-semibold text-ink" : "border-line text-ink-2 hover:border-ink"}`}
              >
                <Author a={a.id} size={22} name />
                {a.id === agent && <span className="ml-auto text-[12px] font-normal text-mute">選択中</span>}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <Conversation key={`${taskId}:${current.id}:${session}`} taskId={taskId} agent={current.id} session={session} />
        </>
      )}
      {history && onOpenHistory && <HistorySheet current={{ taskId, agent: current?.id ?? "", n: session }} onClose={() => setHistory(false)} onOpen={(o) => { setHistory(false); onOpenHistory(o); }} />}
    </div>
  );
}

/** 会話の番号（#1 #2…）。増えても、横になぞって古いものを選べる。選んだ番号が見えるところまで自動で動く */
function SessionChips({ count, session, onPick, onNew }: { count: number; session: number; onPick: (n: number) => void; onNew: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    // scrollIntoView はページ全体も動かすので、この帯の中だけ動かす
    const b = box.current;
    if (el && b) b.scrollTo({ left: el.offsetLeft - b.clientWidth / 2 + el.clientWidth / 2, behavior: "smooth" });
  }, [session, count]);
  return (
    <div ref={box} className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto overscroll-x-contain py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label="会話（セッション）">
      {Array.from({ length: count }, (_, i) => i + 1).map((n) => (
        <button
          key={n}
          type="button"
          aria-pressed={n === session}
          aria-label={`会話 ${n}${n === count ? "（最新）" : ""}`}
          onClick={() => onPick(n)}
          className={`h-7 min-w-7 flex-none rounded-full border px-2 text-[12px] ${n === session ? "border-ink bg-ink font-semibold text-paper" : "border-line text-ink-2 hover:bg-chip"}`}
        >
          #{n}
        </button>
      ))}
      <button type="button" aria-label="新規セッション（新しい会話を始める）" onClick={onNew} className="h-7 flex-none whitespace-nowrap rounded-full border border-dashed border-line-2 px-2.5 text-[12px] text-ink-2 hover:bg-chip">
        ＋ 新規セッション
      </button>
    </div>
  );
}

type HistoryRow = { taskId: number; agent: string; n: number; title: string; messages: number; at: number; preview: string };

/** 過去の会話の一覧。Inkvault 経由で開いた会話すべて（タスクの agent 付箋・Agent の画面）。新しい順 */
function HistorySheet({ current, onClose, onOpen }: { current: ChatOpen; onClose: () => void; onOpen: (o: ChatOpen) => void }) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [err, setErr] = useState("");
  useEffect(() => {
    let dead = false;
    fetch("/api/task-chat/history")
      .then((r) => json<{ rows: HistoryRow[]; failed: string[] }>(r))
      .then((x) => {
        if (dead) return;
        setRows(x.rows);
        setFailed(x.failed ?? []);
      })
      .catch((e) => !dead && setErr(e instanceof Error ? e.message : "一覧を読めませんでした"));
    return () => {
      dead = true;
    };
  }, []);
  return (
    <Sheet label="過去の会話" onClose={onClose}>
      <SheetCard className="max-h-[70dvh]">
        <div className="flex items-center justify-between px-4 pb-1 pt-3">
          <h2 className="m-0 text-[15px] font-bold">過去の会話</h2>
          <button onClick={onClose} aria-label="閉じる" className="flex size-8 items-center justify-center rounded-full text-mute hover:bg-chip">×</button>
        </div>
        <div className="max-h-[calc(70dvh-48px)] overflow-y-auto px-2 pb-3">
          {err && <div role="alert" className="px-2 py-3 text-[12.5px] text-orange">{err}</div>}
          {!rows && !err && <div className="px-2 py-6 text-center text-[12.5px] text-mute">読み込み中…</div>}
          {rows && rows.length === 0 && <div className="px-2 py-6 text-center text-[12.5px] text-mute">まだ会話がありません</div>}
          {failed.length > 0 && <div className="px-2 pb-1 text-[11.5px] text-mute">{failed.join("・")} の履歴は読めませんでした</div>}
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {rows?.map((r) => {
              const on = r.taskId === current.taskId && r.agent === current.agent && r.n === current.n;
              return (
                <li key={`${r.taskId}:${r.agent}:${r.n}`}>
                  <button onClick={() => onOpen({ taskId: r.taskId, agent: r.agent, n: r.n })} aria-current={on} className={`flex w-full min-w-0 flex-col gap-0.5 rounded-xl border px-3 py-2 text-left ${on ? "border-ink" : "border-line hover:border-ink"}`}>
                    <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-mute">
                      <span className="flex-none font-semibold text-ink-2">{r.agent}</span>
                      <span className="flex-none">{r.n > 1 ? `#${r.n}` : "#1"}</span>
                      <span className="ml-auto flex-none">{r.at ? ago(r.at) : ""}</span>
                    </span>
                    <span className="truncate text-[13.5px] font-medium text-ink">{r.taskId === FREE_CHAT_ID ? "Agent" : r.title || `タスク ${r.taskId}`}</span>
                    {r.preview && <span className="truncate text-[12px] text-ink-2">{r.preview}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </SheetCard>
    </Sheet>
  );
}

function Conversation({ taskId, agent, session }: { taskId: number; agent: string; session: number }) {
  /** 会話の呼び名（最初の会話は相手の名前だけ、2つめ以降は `名前~番号`） */
  const room = joinChatAgent(agent, session);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [running, setRunning] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [text, setTextRaw] = useState(() => loadChatInput(taskId, room));
  /** 実行中に送ろうとしたとき、順番待ちか割り込みかを選んでもらう */
  const [choosing, setChoosing] = useState(false);
  /** 順番待ちに預けた発言（返事が終わったら順に送られる） */
  const [queue, setQueue] = useState<string[]>([]);
  /** 新しい発言が始まるたびに増やす。古い実行の「履歴の取り直し」が、いまの表示を上書きしないように */
  const gen = useRef(0);
  const setText = (v: string) => {
    setTextRaw(v);
    saveChatInput(taskId, room, v);
  };
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(inputRef, text, 1, 6);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const url = `/api/task-chat/${taskId}/${room}`;

  const load = useCallback(async () => json<{ items: ChatItem[]; running: boolean; after: number; queue?: string[] }>(await fetch(url)), [url]);

  /** 画面が持つ最新の一覧と、この画面から送った発言（履歴の取り直しで消えないように、あとで確かめる） */
  const itemsRef = useRef<ChatItem[]>([]);
  itemsRef.current = items;
  const sentRef = useRef<{ lid: string; text: string; expect: number }[]>([]);
  /** 取り直した履歴に、送った発言が入っていなければ足す（Hermes に残るのが遅れても、画面から消さない） */
  const withSent = useCallback((list: ChatItem[]): ChatItem[] => {
    let out = list;
    for (const s of sentRef.current) {
      if (out.filter((i) => i.kind === "user" && i.text === s.text).length < s.expect) out = [...out, { kind: "user", text: s.text, at: Date.now() }];
    }
    return out;
  }, []);

  // 履歴を読んでから、続きの出来事を受ける（途中のものは、その実行の頭から）
  useEffect(() => {
    let es: EventSource | null = null;
    let dead = false;
    let refetch: ReturnType<typeof setTimeout> | null = null;
    /** 受けた最後の通し番号。サーバーが再起動すると番号が 0 から数え直しになり、古い番号のままだと新しい出来事が届かない */
    let lastSeq = 0;
    const open = (after: number) => {
      es?.close();
      lastSeq = after;
      es = new EventSource(`${url}/stream?after=${after}`);
      es.addEventListener("ready", (m) => {
        try {
          const s = Number((JSON.parse((m as MessageEvent).data) as { seq?: number }).seq);
          // 番号が戻っていたら、サーバーが作り直された。履歴を読み直して、つなぎ直す
          if (Number.isFinite(s) && s < lastSeq) start();
        } catch {
          // 古いサーバー（番号なし）は何もしない
        }
      });
      es.addEventListener("chat", (m) => {
        const ev = JSON.parse((m as MessageEvent).data) as ChatEvent;
        if (typeof ev.seq === "number") lastSeq = Math.max(lastSeq, ev.seq);
        if (ev.type === "queue.updated") return setQueue(Array.isArray(ev.data.items) ? (ev.data.items as unknown[]).map(String) : []);
        setItems((cur) => applyChatEvent(cur, ev));
        if (ev.type === "user.message") {
          gen.current++;
          if (refetch) clearTimeout(refetch);
          setRunning(true);
        }
        else if ((ev.type.startsWith("run.") && ev.type !== "run.started") || ev.type === "error") {
          setRunning(false);
          // 終わったら、Hermes に残った正式な履歴（道具の結果まで）に置き換える
          if (refetch) clearTimeout(refetch);
          const g = gen.current;
          // 見ているなら既読にする（サーバーは返事が終わると未読にするので、それより後に送る）。見ていない（裏・別の画面）なら未読のまま
          if (ev.type === "run.completed" && taskId !== FREE_CHAT_ID) {
            setTimeout(() => {
              if (dead || document.visibilityState !== "visible") return;
              void fetch(`/api/apptasks/${taskId}/read`, { method: "POST" }).then(() => dispatchEvent(new Event("inkvault-task-read"))).catch(() => {});
            }, 1500);
          }
          refetch = setTimeout(() => void load().then((r) => !dead && g === gen.current && r.items.length > 0 && setItems(withSent(r.items))).catch(() => {}), 400);
        }
      });
    };
    const start = () =>
      load()
        .then((h) => {
          if (dead) return;
          // 取り直しの前に送ったものが、まだ履歴に無ければ残す。仮のままのものも消さない
          setItems((cur) => withSent([...h.items, ...cur.filter((i) => i.kind === "user" && i.pending)]));
          setRunning(h.running);
          setQueue(h.queue ?? []);
          setLoaded(true);
          open(h.after);
        })
        .catch((e) => {
          if (dead) return;
          setError(e instanceof Error ? e.message : String(e));
          setLoaded(true);
        });
    void start();
    return () => {
      dead = true;
      if (refetch) clearTimeout(refetch);
      es?.close();
    };
  }, [load, url, withSent, taskId]);

  // 下を見ているときだけ、流れに合わせて追いかける（ページ全体は動かさない）
  useEffect(() => {
    const el = boxRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items, running]);

  const fileRef = useRef<HTMLInputElement>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  /** 写真を縮めて入れ、入力欄の終わりに Markdown を足す（送るときに、agent へ画像として届く） */
  const addPhotos = async (fs: File[]) => {
    if (!fs.length) return;
    setPhotoBusy(true);
    try {
      for (const f of fs) {
        const md = await uploadImage(f, "chat", String(taskId));
        setText(`${inputRef.current?.value ?? ""}${inputRef.current?.value && !inputRef.current.value.endsWith("\n") ? "\n" : ""}${md}\n`);
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : "写真を入れられませんでした", "error");
    } finally {
      setPhotoBusy(false);
    }
  };
  const send = async (override?: string, mode?: "queue" | "interrupt") => {
    const t = (override ?? text).trim();
    if (!t || sending) return;
    // 実行中は、順番待ちか割り込みかを選んでから（選ぶ前は送らない）
    if ((running || isRunning(items)) && !mode) return setChoosing(true);
    setChoosing(false);
    setSending(true);
    setError(null);
    // 先に画面に出して、入力欄を空ける。送れなかったときだけ、外して入力欄に戻す（順番待ちは、待ちの一覧に出るので仮の発言は出さない）
    const lid = `l${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
    const optimistic = mode !== "queue";
    if (optimistic) {
      sentRef.current.push({ lid, text: t, expect: itemsRef.current.filter((i) => i.kind === "user" && i.text === t).length + 1 });
      setItems((cur) => [...cur, { kind: "user", text: t, at: Date.now(), pending: true, lid }]);
    }
    if (override === undefined) setText("");
    stick.current = true;
    try {
      const r = await fetch(`${url}/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: t, ...(mode ? { mode } : {}) }) });
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!r.ok || j.ok === false) throw new Error(j.error ?? `送れませんでした（${r.status}）`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // 返事の出来事がもう届いていれば（仮の発言が本物になっていれば）、裏では届いている。失敗にしない
      const landed = optimistic && !itemsRef.current.some((i) => i.kind === "user" && i.lid === lid);
      if (!landed) {
        if (optimistic) {
          sentRef.current = sentRef.current.filter((x) => x.lid !== lid);
          setItems((cur) => cur.filter((i) => !(i.kind === "user" && i.lid === lid)));
        }
        if (override === undefined && !inputRef.current?.value) setText(t);
        setError(msg);
        toast(`送れませんでした: ${msg}`, "error");
      }
    } finally {
      setSending(false);
    }
  };
  const clearQueue = () => void fetch(`${url}/queue/clear`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => {});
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
  const last = items[items.length - 1];
  // 返事を待っていて、まだ本文が流れていないとき、入力中の点を出す
  const typing = busy && !(last?.kind === "assistant" && last.streaming);
  const canSend = !!text.trim() && !sending;
  return (
    <>
      <div
        ref={boxRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
        className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain rounded-xl bg-chip/40 p-3"
        aria-live="polite"
      >
        {!loaded && <div className="m-auto text-[12.5px] text-mute">読み込み中…</div>}
        {loaded && items.length === 0 && (
          <div className="m-auto text-center text-[12.5px] leading-relaxed text-mute">
            まだ会話はありません。
            <br />
            {taskId === FREE_CHAT_ID ? "なんでも話しかけてみましょう。" : "このタスクのことを話しかけてみましょう。"}
          </div>
        )}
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
        {typing && (
          <div className="flex items-end gap-2" aria-label="返事を待っています">
            <Author a={agent} size={24} />
            <div className="flex gap-1 rounded-2xl rounded-bl-md bg-paper px-3.5 py-3 shadow-sm">
              {[0, 1, 2].map((n) => (
                <span key={n} className="size-1.5 animate-pulse rounded-full bg-mute" style={{ animationDelay: `${n * 160}ms` }} />
              ))}
            </div>
          </div>
        )}
      </div>
      {error && (
        <div role="alert" className="mt-2 flex-none rounded-lg bg-chip px-3 py-2 text-[12.5px] text-ink-2">
          {error}
        </div>
      )}
      {queue.length > 0 && (
        <div className="mt-2 flex-none rounded-lg border border-dashed border-line-2 bg-paper px-3 py-2 text-[12.5px]" aria-label="順番待ち">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-ink">順番待ち {queue.length} 件（返事が終わったら送ります）</span>
            <button onClick={clearQueue} className="min-h-7 flex-none rounded-md px-2 text-mute hover:text-ink">
              取り消す
            </button>
          </div>
          <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0 text-ink-2">
            {queue.map((q, i) => (
              <li key={i} className="truncate">
                {i + 1}. {plainPhotos(q)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {choosing && (
        <div role="group" aria-label="実行中の送り方" className="mt-2 flex flex-none flex-col gap-1.5 rounded-xl border border-ink bg-paper p-2 text-[13px]">
          <div className="px-1 text-[12px] text-mute">返事の途中です。どう送りますか？</div>
          <button onClick={() => void send(undefined, "queue")} className="flex min-h-11 flex-col items-start justify-center rounded-lg border border-line-2 px-3 text-left hover:border-ink">
            <span className="font-semibold text-ink">順番待ちに入れる</span>
            <span className="text-[11.5px] text-mute">いまの返事が終わってから送ります</span>
          </button>
          <button onClick={() => void send(undefined, "interrupt")} className="flex min-h-11 flex-col items-start justify-center rounded-lg border border-line-2 px-3 text-left hover:border-ink">
            <span className="font-semibold text-ink">割り込む</span>
            <span className="text-[11.5px] text-mute">いまの返事を止めて、すぐ送ります</span>
          </button>
          <button onClick={() => setChoosing(false)} className="min-h-8 text-[12px] text-mute hover:text-ink">
            やめる
          </button>
        </div>
      )}
      <div className="mt-2 flex flex-none items-end gap-2">
        <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { const fs = imageFiles(e.target.files); e.target.value = ""; void addPhotos(fs); }} />
        <button onClick={() => fileRef.current?.click()} disabled={photoBusy} aria-label="写真を付ける" title="写真を付ける（撮る・選ぶ）" className="flex size-10 flex-none items-center justify-center rounded-full border border-line-2 text-ink-2 hover:border-ink disabled:opacity-50">
          {photoBusy ? <span className="size-4 animate-spin rounded-full border-2 border-line-2 border-t-ink" /> : (
            <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 8h3l1.5-2h7L17 8h3v11H4z" />
              <circle cx="12" cy="13" r="3.2" />
            </svg>
          )}
        </button>
        <textarea
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            const fs = imageFiles(e.clipboardData.files);
            if (!fs.length) return;
            e.preventDefault();
            void addPhotos(fs);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            // 送る: Ctrl／Cmd + Enter。マウスの端末では Enter でも送る（Shift + Enter は改行）。
            // 指の端末（スマホ・タブレット）は Enter が改行で、送るのは右の矢印のボタン
            const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
            if (e.ctrlKey || e.metaKey || (!e.shiftKey && !touch)) {
              e.preventDefault();
              void send();
            }
          }}
          rows={1}
          placeholder="メッセージ"
          aria-label="話しかける"
          className="min-h-10 min-w-0 flex-1 resize-none overflow-hidden rounded-[20px] border border-line-2 bg-paper px-4 py-2 text-[14px] leading-snug text-ink outline-none placeholder:text-mute focus:border-ink"
        />
        {busy && !text.trim() ? (
          <button onClick={stop} aria-label="止める" title="止める" className="flex size-10 flex-none items-center justify-center rounded-full border border-ink text-ink">
            <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <rect x="5" y="5" width="14" height="14" rx="2" />
            </svg>
          </button>
        ) : (
          <button onClick={() => void send()} disabled={!canSend} aria-label="送る" title="送る" className="flex size-10 flex-none items-center justify-center rounded-full bg-ink text-paper disabled:bg-line-2">
            <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 19V5M5 12l7-7 7 7" />
            </svg>
          </button>
        )}
      </div>
    </>
  );
}

function Item({ it, agent, onApprove }: { it: ChatItem; agent: string; onApprove: (a: ChatApproval, choice: string) => void }) {
  switch (it.kind) {
    case "user":
      return (
        <div className="flex justify-end">
          <div className="max-w-[82%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-ink px-3.5 py-2 text-[14px] leading-snug text-paper">
            <WithPhotos text={it.text} />
          </div>
        </div>
      );
    case "assistant":
      return (
        <div className="flex items-end gap-2">
          <span className="flex-none pb-0.5"><Author a={agent} size={24} /></span>
          <div className="min-w-0 max-w-[88%] break-words rounded-2xl rounded-bl-md bg-paper px-3.5 py-2 text-[14px] leading-relaxed text-ink shadow-sm">
            <WithPhotos text={it.text}>{(t) => <RichText text={t} />}</WithPhotos>
            {it.streaming && <span className="ml-0.5 inline-block h-3.5 w-1 animate-pulse bg-ink-2 align-middle" />}
          </div>
        </div>
      );
    case "thinking":
      return (
        <details open={it.streaming} className="ml-8 rounded-lg border border-dashed border-line-2 px-2.5 py-1.5 text-[12px] text-mute">
          <summary className="cursor-pointer select-none">{it.streaming ? "考えています…" : "考えたこと"}</summary>
          <div className="mt-1 whitespace-pre-wrap break-words text-ink-2">{it.text}</div>
        </details>
      );
    case "tool":
      return <ToolCard t={it} />;
    case "approval":
      return (
        <div role="group" aria-label="許可のお願い" className="ml-8 rounded-lg border border-line-2 bg-paper px-3 py-2 text-[12.5px]">
          <div className="font-semibold text-ink">許可のお願い</div>
          {it.description && <div className="mt-0.5 text-ink-2">{it.description}</div>}
          {it.command && <pre className="my-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-chip p-2 font-mono text-[11.5px] text-ink-2">{it.command}</pre>}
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
      return <div role="alert" className="ml-8 rounded-lg bg-paper px-3 py-2 text-[12.5px] text-ink-2">{it.text}</div>;
  }
}

function ToolCard({ t }: { t: ChatTool }) {
  const hasArgs = t.args && typeof t.args === "object" ? Object.keys(t.args as object).length > 0 : !!t.args;
  const dot = t.status === "running" ? "animate-pulse bg-ink-2" : t.status === "error" ? "bg-red-500" : "bg-green-600";
  return (
    <details className="ml-8 rounded-lg border border-line-2 bg-paper px-2.5 py-1.5 text-[12px]">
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
