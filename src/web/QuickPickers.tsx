// タスクのすぐ追加の欄で使う、プロジェクトと期限の選択ポップアップ（ブラウザ標準の select・日付入力は使わない）。
import { useEffect, useState, type ReactNode } from "react";
import { chatRefLabel, normalizeChatRef } from "../shared/chat-ref";
import { DUE_PRESETS, monthGrid, weekdayOf } from "../shared/due-presets";
import { localDay } from "../shared/time";
import { TAG_SEP } from "../shared/tag-path";
import { ProjectGlyph, useProjectEmojis } from "./memo-light";
import { type TagNode, tagTree } from "./tag-tree";
import { Glyph, Sheet, SheetCard } from "./sheet";

const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}（${WEEK[weekdayOf(d)]}）`;

const ROW = "flex min-h-12 w-full items-center gap-3 px-4 text-left text-[14.5px] text-ink hover:bg-chip/60";

/** プロジェクトを選ぶ。ネスト（仕事/A社）は束に畳んで、押すと開く。選ぶとすぐ閉じる */
export function ProjectSheet({ projects, value, onPick, onClose }: { projects: string[]; value: string; onPick: (p: string) => void; onClose: () => void }) {
  const emojis = useProjectEmojis();
  const names = new Set(projects);
  // 選んでいるものの上の束は、はじめから開いておく
  const [open, setOpen] = useState<ReadonlySet<string>>(() => {
    const s = new Set<string>();
    const parts = value.split(TAG_SEP);
    for (let k = 1; k < parts.length; k++) s.add(parts.slice(0, k).join(TAG_SEP));
    return s;
  });
  const toggle = (path: string) => setOpen((o) => { const n = new Set(o); if (n.has(path)) n.delete(path); else n.add(path); return n; });
  const choose = (p: string) => {
    onPick(p);
    onClose();
  };
  const pad = (depth: number) => ({ paddingLeft: 16 + depth * 20 });
  const row = (path: string, label: string, depth: number) => (
    <li key={`p-${path}`} role="option" aria-selected={path === value}>
      <button onClick={() => choose(path)} style={pad(depth)} className={`${ROW} ${path === value ? "font-semibold" : ""}`}>
        <span className="flex-none text-mute"><ProjectGlyph emoji={emojis[path]} size={16} /></span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {path === value && <Glyph name="check" size={18} />}
      </button>
    </li>
  );
  const walk = (n: TagNode, depth: number): ReactNode => {
    if (n.children.length === 0) return row(n.path, n.label, depth);
    const isOpen = open.has(n.path);
    return (
      <li key={`g-${n.path}`} role="presentation">
        <button onClick={() => toggle(n.path)} aria-expanded={isOpen} style={pad(depth)} className={`${ROW} font-medium`}>
          <span className="flex-none text-mute"><ProjectGlyph emoji={emojis[n.path]} size={16} /></span>
          <span className="min-w-0 flex-1 truncate">{n.label}</span>
          <span className="flex-none text-[11px] text-mute tabular-nums">{n.count + (n.isTag ? 1 : 0)}</span>
          <span className={`flex-none text-mute transition-transform ${isOpen ? "rotate-90" : ""}`} aria-hidden="true"><svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round"><path d="M9 6l6 6-6 6" /></svg></span>
        </button>
        {isOpen && (
          <ul role="group" className="m-0 list-none p-0">
            {names.has(n.path) && row(n.path, n.label, depth + 1)}
            {n.children.map((c) => walk(c, depth + 1))}
          </ul>
        )}
      </li>
    );
  };
  return (
    <Sheet label="プロジェクトを選ぶ" onClose={onClose}>
      <SheetCard>
        <div className="px-4 pb-1 pt-3.5 text-[12px] font-semibold text-mute">プロジェクト</div>
        <ul role="listbox" aria-label="プロジェクト" className="m-0 max-h-[52vh] list-none overflow-y-auto p-0 pb-1.5">
          {row("", "プロジェクトなし", 0)}
          {tagTree(projects).map((n) => walk(n, 0))}
        </ul>
      </SheetCard>
    </Sheet>
  );
}

/** 期限を選ぶ。今日・明日・今週末・今月末はすぐ選べて、そのほかはカレンダーから。選ぶとすぐ閉じる */
export function DueSheet({ value, onPick, onClose }: { value: string | null; onPick: (d: string | null) => void; onClose: () => void }) {
  const today = localDay();
  const start = value ?? today;
  const [ym, setYm] = useState({ y: Number(start.slice(0, 4)), m: Number(start.slice(5, 7)) });
  const choose = (d: string | null) => {
    onPick(d);
    onClose();
  };
  const move = (n: number) => setYm(({ y, m }) => {
    const t = new Date(Date.UTC(y, m - 1 + n, 1));
    return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1 };
  });
  const thisMonth = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7));
  const canPrev = ym.y * 12 + ym.m > thisMonth;
  const nav = "flex size-10 flex-none items-center justify-center rounded-full text-ink-2 hover:bg-chip disabled:opacity-30";
  return (
    <Sheet label="期限を選ぶ" onClose={onClose}>
      <SheetCard>
        <div className="flex items-center px-4 pb-0 pt-3.5">
          <div className="flex-1 text-[12px] font-semibold text-mute">期限</div>
          {value && (
            <button onClick={() => choose(null)} className="-mr-2 flex h-8 items-center rounded-pill px-3 text-[12.5px] text-ink-2 hover:bg-chip">
              期限なし
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-1.5 p-2.5">
          {DUE_PRESETS(today).map((p) => (
            <button
              key={p.label}
              aria-pressed={value === p.due}
              onClick={() => choose(p.due)}
              className={`flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-2xl px-2 py-2 active:scale-[.97] ${value === p.due ? "bg-lime-soft text-lime-ink" : "bg-chip/70 text-ink"}`}
            >
              <span className="text-[14px] font-semibold">{p.label}</span>
              <span className="text-[11px] opacity-70">{md(p.due)}</span>
            </button>
          ))}
        </div>
        <div className="mx-2.5 mb-2.5 rounded-2xl border border-line px-1.5 pb-2 pt-1">
          <div className="flex items-center">
            <button onClick={() => move(-1)} disabled={!canPrev} aria-label="前の月" className={nav}>
              <Glyph name="back" size={18} />
            </button>
            <div className="flex-1 text-center text-[13.5px] font-semibold tabular-nums">{ym.y}年{ym.m}月</div>
            <button onClick={() => move(1)} aria-label="次の月" className={nav}>
              <span className="rotate-180"><Glyph name="back" size={18} /></span>
            </button>
          </div>
          <div className="grid grid-cols-7 text-center text-[11px] text-mute">
            {WEEK.map((w) => (
              <div key={w} className="py-1">{w}</div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {monthGrid(ym.y, ym.m).map((d, i) =>
              d ? (
                <button
                  key={d}
                  disabled={d < today}
                  aria-label={md(d)}
                  aria-pressed={d === value}
                  onClick={() => choose(d)}
                  className={`mx-auto my-0.5 flex size-10 items-center justify-center rounded-full text-[13.5px] tabular-nums disabled:text-mute/40 ${d === value ? "bg-ink font-semibold text-paper" : d === today ? "border border-ink text-ink" : "text-ink hover:bg-chip"}`}
                >
                  {Number(d.slice(8, 10))}
                </button>
              ) : (
                <span key={`e${i}`} />
              ),
            )}
          </div>
        </div>
      </SheetCard>
    </Sheet>
  );
}

interface ChatCandidate {
  ref: string;
  chat: string;
  title: string;
  network: string;
  unread: number;
  muted: boolean;
  readOnly: boolean;
  lastText: string;
}

/** chat カード（返信欄）の宛先を付ける・付け替える・外す。Beeper の未読のあるチャットから選ぶか、宛先（120 や personal:11045）を直接入れる。選ぶとすぐ閉じる */
export function ChatSheet({ value, onPick, onClose }: { value: string | null; onPick: (ref: string | null) => void; onClose: () => void }) {
  const [list, setList] = useState<ChatCandidate[] | null>(null);
  const [note, setNote] = useState("");
  const [text, setText] = useState("");
  useEffect(() => {
    let alive = true;
    fetch("/api/chat-candidates")
      .then((r) => r.json() as Promise<{ enabled: boolean; reason?: string; error?: string; chats: ChatCandidate[] }>)
      .then((x) => {
        if (!alive) return;
        setList(x.chats);
        setNote(x.reason ?? x.error ?? "");
      })
      .catch(() => alive && (setList([]), setNote("候補を読めませんでした（宛先を直接入れられます）")));
    return () => {
      alive = false;
    };
  }, []);
  const choose = (ref: string | null) => {
    onPick(ref);
    onClose();
  };
  const norm = normalizeChatRef(text);
  return (
    <Sheet label="chat の宛先を付ける" onClose={onClose}>
      <SheetCard>
        <div className="flex items-center px-4 pb-1 pt-3.5">
          <div className="flex-1 text-[12px] font-semibold text-mute">chat（返信欄）の宛先</div>
          {value && (
            <button onClick={() => choose(null)} className="-mr-2 flex h-8 items-center rounded-pill px-3 text-[12.5px] text-ink-2 hover:bg-chip">
              外す
            </button>
          )}
        </div>
        <form
          className="flex items-center gap-2 px-3 pb-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (norm) choose(norm);
          }}
        >
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="120:24379（Beeper）か personal:11045（メール）"
            aria-label="宛先を直接入れる"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="min-h-10 min-w-0 flex-1 rounded-lg border border-line bg-transparent px-3 text-[13.5px] text-ink outline-none placeholder:text-mute"
          />
          <button type="submit" disabled={!norm} className="min-h-10 flex-none rounded-pill bg-ink px-4 text-[13px] font-semibold text-paper disabled:opacity-30">付ける</button>
        </form>
        {text.trim() && !norm && <div className="px-4 pb-2 text-[11.5px] text-orange-ink">形が違います（Beeper は 120 か 120:24379、メールは アカウント名:番号）</div>}
        <div className="px-4 pb-1 pt-1 text-[12px] font-semibold text-mute">Beeper の未読のチャット</div>
        <ul className="m-0 max-h-[40vh] list-none overflow-y-auto p-0 pb-1.5">
          {!list && <li className="px-4 py-3 text-[13px] text-mute">読み込み中…</li>}
          {list && list.length === 0 && <li className="px-4 py-3 text-[13px] text-mute">{note || "未読のチャットはありません"}</li>}
          {list?.map((c) => (
            <li key={c.ref}>
              <button onClick={() => choose(c.ref)} className={`${ROW} !min-h-14 py-1.5 ${normalizeChatRef(value) === c.ref ? "font-semibold" : ""}`}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{c.title || chatRefLabel(c.ref)}</span>
                  <span className="block truncate text-[11.5px] font-normal text-mute">{c.network}{c.unread ? ` · 未読 ${c.unread}` : ""}{c.muted ? " · ミュート" : ""}{c.readOnly ? " · 返信不可" : ""}{c.lastText ? ` · ${c.lastText}` : ""}</span>
                </span>
                {normalizeChatRef(value) === c.ref && <Glyph name="check" size={18} />}
              </button>
            </li>
          ))}
        </ul>
      </SheetCard>
    </Sheet>
  );
}
