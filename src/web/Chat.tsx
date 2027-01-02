// Chat の画面。Beeper とメールの連絡（返信の付箋 chat がつくタスク）を、媒体ごとに一覧して、そのまま返せる。
// 大きく Beeper / メールに分け、Beeper はネットワーク（Instagram・LINE…）、メールはアカウントで絞れる。
// 返信の部品は、タスク画面の chat カード（TaskReply）をそのまま使う
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { json } from "./memo-light";
import { Glyph } from "./sheet";
import { COL, ago } from "./ui";
import { TaskReply } from "./TaskReply";
import { groupChatThreads, type ChatGroup } from "../shared/chat-group";
import { mailAccountOf } from "../shared/chat-ref";
import type { AppTask, ChatThreads } from "../shared/types";

type Channel = "beeper" | "mail";
type Status = "todo" | "done" | "all";
const CHANNELS: { id: Channel; label: string }[] = [
  { id: "beeper", label: "Beeper" },
  { id: "mail", label: "メール" },
];
const STATUSES: { id: Status; label: string; icon: "list" | "select" | "check" }[] = [
  { id: "all", label: "すべて", icon: "list" },
  { id: "todo", label: "未完了", icon: "select" },
  { id: "done", label: "完了", icon: "check" },
];

/** 小さなアイコンのボタン。押すと選び肢が下に開く（外を押すか選ぶと閉じる）。既定以外を選んでいると点が付く */
function IconMenu({ icon, label, active, children }: { icon: "list" | "select" | "check" | "filter"; label: string; active: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    addEventListener("pointerdown", off);
    return () => removeEventListener("pointerdown", off);
  }, [open]);
  return (
    <div ref={box} className="relative flex-none">
      <button type="button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={`relative flex size-9 items-center justify-center rounded-xl border ${active ? "border-ink text-ink" : "border-line text-ink-2"} hover:border-ink`}>
        <Glyph name={icon} size={16} />
        {active && <span aria-hidden="true" className="absolute right-1 top-1 size-1.5 rounded-full bg-ink" />}
      </button>
      {open && (
        <div role="menu" aria-label={label} className="absolute right-0 top-10 z-20 flex max-h-72 min-w-36 flex-col gap-0.5 overflow-y-auto rounded-xl border border-line bg-panel p-1 shadow-[0_8px_24px_rgba(0,0,0,0.15)]">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

const load = <T,>(k: string, ok: (v: string) => boolean, d: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v && ok(v) ? (v as unknown as T) : d;
  } catch {
    return d;
  }
};
const save = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    // 覚えられなくても、画面は動く
  }
};

export function ChatPage() {
  const [channel, setChannelRaw] = useState<Channel>(() => load("inkvault-chat-channel", (v) => v === "beeper" || v === "mail", "beeper" as Channel));
  const [status, setStatus] = useState<Status>("all");
  const [network, setNetwork] = useState<string | null>(null);
  const [account, setAccount] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [data, setData] = useState<ChatThreads | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const seq = useRef(0);

  const setChannel = (c: Channel) => {
    setChannelRaw(c);
    save("inkvault-chat-channel", c);
    // 媒体を替えたら、絞り込みは外す（別の媒体のネットワーク名・アカウント名は無い）
    setNetwork(null);
    setAccount(null);
    setOpenKey(null);
  };

  const reload = useCallback(() => {
    const my = ++seq.current;
    const p = new URLSearchParams({ channel, status });
    if (network) p.set("network", network);
    if (account) p.set("account", account);
    if (q.trim()) p.set("q", q.trim());
    fetch(`/api/chat-threads?${p}`)
      .then((r) => json<ChatThreads>(r))
      .then((x) => {
        if (my !== seq.current) return;
        setData(x);
        setError(null);
      })
      .catch((e) => my === seq.current && setError(e instanceof Error ? e.message : "読み込めませんでした"));
  }, [channel, status, network, account, q]);

  // 語は打ち終わってから探す。そのほかの絞り込みはすぐ
  useEffect(() => {
    const t = setTimeout(reload, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [reload, q]);
  // 返信を送った・新しい連絡が来たときに取り直す（タスクの画面と同じ知らせ）
  useEffect(() => {
    const on = () => reload();
    addEventListener("inkvault-task-read", on);
    const iv = setInterval(reload, 30_000);
    return () => {
      removeEventListener("inkvault-task-read", on);
      clearInterval(iv);
    };
  }, [reload]);

  // 同じ相手（Beeper のチャット）からの連絡は1行にまとめる。メールは1通ごと
  const groups = useMemo(() => (data ? groupChatThreads(data.tasks, channel) : []), [data, channel]);
  const openGroup = useMemo(() => groups.find((g) => g.key === openKey) ?? null, [groups, openKey]);
  const open = openGroup?.open ?? null;
  const filters = channel === "beeper" ? data?.networks ?? [] : data?.accounts ?? [];
  const current = channel === "beeper" ? network : account;
  const setCurrent = channel === "beeper" ? setNetwork : setAccount;

  return (
    <div className="h-full overflow-hidden">
      <div className={`${COL} flex h-full flex-col`}>
        <header className="flex flex-none items-center gap-3 px-5 pb-1 pt-3">
          <h1 className="m-0 text-[22px] font-bold">Chat</h1>
          <div role="tablist" aria-label="媒体" className="ml-auto flex rounded-full border border-line p-0.5">
            {CHANNELS.map((c) => (
              <button key={c.id} role="tab" aria-selected={channel === c.id} onClick={() => setChannel(c.id)} className={`h-8 rounded-full px-4 text-[13px] transition-colors ${channel === c.id ? "bg-ink font-semibold text-paper" : "text-ink-2"}`}>
                {c.label}
              </button>
            ))}
          </div>
        </header>
        <div className="flex min-h-0 flex-1 gap-3 px-3 pb-3 pt-1">
          {/* 一覧。狭い画面では、会話を開いたら一覧は隠す */}
          <section className={`flex min-h-0 min-w-0 flex-1 flex-col md:max-w-[420px] md:flex-none md:basis-[380px] ${open ? "hidden md:flex" : ""}`} aria-label="連絡の一覧">
            <div className="flex flex-none flex-col gap-2 pb-2">
              <div className="flex items-center gap-1.5">
                <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={channel === "beeper" ? "Beeper を探す" : "メールを探す"} aria-label="探す" className="h-9 min-w-0 flex-1 rounded-xl border border-line bg-paper px-3 text-[14px] outline-none focus:border-ink" />
                <IconMenu icon={STATUSES.find((x) => x.id === status)!.icon} label={`状態: ${STATUSES.find((x) => x.id === status)!.label}`} active={status !== "all"}>
                  {(close) =>
                    STATUSES.map((st) => (
                      <button key={st.id} role="menuitemradio" aria-checked={status === st.id} onClick={() => { setStatus(st.id); close(); }} className={`flex h-9 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 text-left text-[13px] ${status === st.id ? "bg-chip font-semibold text-ink" : "text-ink-2 hover:bg-chip/60"}`}>
                        <Glyph name={st.icon} size={15} />
                        {st.label}
                        {st.id !== "all" && data ? <span className="ml-auto pl-3 text-[11px] opacity-70">{data.counts[st.id]}</span> : null}
                      </button>
                    ))
                  }
                </IconMenu>
                <IconMenu icon="filter" label={`${channel === "beeper" ? "ネットワーク" : "アカウント"}: ${current ?? "すべて"}`} active={current !== null}>
                  {(close) => (
                    <>
                      <button role="menuitemradio" aria-checked={current === null} onClick={() => { setCurrent(null); close(); }} className={`flex h-9 items-center whitespace-nowrap rounded-lg px-2.5 text-left text-[13px] ${current === null ? "bg-chip font-semibold text-ink" : "text-ink-2 hover:bg-chip/60"}`}>すべて</button>
                      {filters.map((f) => (
                        <button key={f.name} role="menuitemradio" aria-checked={current === f.name} onClick={() => { setCurrent(f.name); close(); }} className={`flex h-9 items-center whitespace-nowrap rounded-lg px-2.5 text-left text-[13px] ${current === f.name ? "bg-chip font-semibold text-ink" : "text-ink-2 hover:bg-chip/60"}`}>
                          {f.name}
                          <span className="ml-auto pl-3 text-[11px] opacity-70">{f.count}</span>
                        </button>
                      ))}
                    </>
                  )}
                </IconMenu>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {error && <div role="alert" className="py-3 text-[12.5px] text-orange">{error}</div>}
              {!data && !error && <div className="py-6 text-center text-[12.5px] text-mute">読み込み中…</div>}
              {data && data.tasks.length === 0 && <div className="py-8 text-center text-[13px] text-mute">該当する連絡はありません</div>}
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {groups.map((g) => (
                  <Row key={g.key} g={g} channel={channel} on={g.key === openKey} onOpen={() => setOpenKey(g.key)} />
                ))}
              </ul>
              {data && data.total > data.tasks.length && <div className="py-3 text-center text-[11.5px] text-mute">新しい順に {data.tasks.length} 件まで（全 {data.total} 件。絞り込みで探せます）</div>}
            </div>
          </section>
          {/* 返信（タスク画面の chat カードと同じ部品） */}
          <section className={`min-h-0 min-w-0 flex-1 flex-col ${open ? "flex" : "hidden md:flex"}`} aria-label="返信">
            {open ? (
              <>
                <div className="flex flex-none items-center gap-2 pb-2">
                  <button onClick={() => setOpenKey(null)} aria-label="一覧へ戻る" className="flex h-8 items-center rounded-full border border-line px-3 text-[12.5px] text-ink-2 md:hidden">← 一覧</button>
                  <a href={`#/todo/${open.id}`} className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink no-underline" title="タスクとして開く">{channel === "beeper" && openGroup ? `${openGroup.name}${openGroup.network ? `（${openGroup.network}）` : ""}` : open.title}</a>
                </div>
                <div className="min-h-0 flex-1 rounded-2xl border border-line bg-panel p-3">
                  <TaskReply key={open.id} taskId={open.id} onSent={() => reload()} />
                </div>
              </>
            ) : (
              <div className="m-auto text-[13px] text-mute">連絡を選ぶと、ここで返せます</div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function Row({ g, channel, on, onOpen }: { g: ChatGroup; channel: Channel; on: boolean; onOpen: () => void }) {
  const done = g.done;
  const t = g.open;
  const simple = channel === "beeper";
  return (
    <li>
      <button onClick={onOpen} aria-current={on} className={`flex w-full min-w-0 flex-col gap-0.5 rounded-xl border px-3 py-2 text-left transition-colors ${on ? "border-ink bg-chip/50" : "border-line hover:border-ink"} ${done ? "opacity-60" : ""}`}>
        <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-mute">
          {(g.unread || g.needsReply) && !done && <span aria-label={g.unread ? "未読" : "返事待ち"} className={`size-2 flex-none rounded-full ${g.unread ? "bg-lime-ink" : "bg-orange"}`} />}
          <span className="min-w-0 truncate">{simple ? g.network ?? "Beeper" : mailAccountOf(t) ?? "メール"}</span>
          {simple && g.openCount > 1 && <span aria-label={`未完了 ${g.openCount} 件`} className="flex-none rounded-full bg-chip px-1.5 text-[10.5px] text-ink-2">{g.openCount}</span>}
          <span className="ml-auto flex-none">{ago(g.at)}</span>
        </span>
        <span className={`truncate text-[13.5px] ${g.unread && !done ? "font-bold" : "font-medium"} text-ink`}>{simple ? g.name : t.title}</span>
        {simple && g.preview && <span className="truncate text-[12px] text-ink-2">{g.preview}</span>}
      </button>
    </li>
  );
}
