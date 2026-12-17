import { IconButton } from "./sheet";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { ing } from "./dots";
import { type Card, type CardOption, type Snapshot, type SnoozeKind } from "../shared/types";
import { act, ActFailed, hideCard, isHiddenCard, markSeen, refreshSnapshot, unhideCard } from "./api";
import { TaskBadges, refsIn } from "./badges";
import { Avatar, Icon, ago, profileOf } from "./ui";
import { CopyRef, toast, useLongPress } from "./touch";
import { AmoebaLoader } from "./loading";

const TONE: Record<CardOption["tone"], string> = {
  primary: "bg-approve text-on-approve border-transparent",
  default: "border-line-2 text-ink",
  muted: "border-transparent bg-chip text-ink-2",
  quiet: "border-line text-mute",
  danger: "border-red-line text-red-ink",
};

const BADGE: Record<string, string> = {
  permission: "bg-orange-soft text-orange-ink",
  blocked: "bg-orange-soft text-orange-ink",
  review: "bg-lime-soft text-lime-ink",
  triage: "bg-blue-soft text-blue",
  note: "bg-blue-soft text-blue",
  confirm: "bg-blue-soft text-blue",
  reply: "bg-blue-soft text-blue",
  todo: "bg-blue-soft text-blue",
};

const SOURCE: Record<string, string> = { mail: "メール", beeper: "Beeper", ops: "ops", imported: "タスク" };

const DOT: Record<Card["kind"], string> = {
  permission: "var(--color-ring-orange)",
  blocked: "var(--color-ring-orange)",
  review: "var(--color-ring-lime)",
  triage: "#8FB8FF",
  note: "#8FB8FF",
  confirm: "#B8A1FF",
  reply: "#B8A1FF",
  todo: "#B8A1FF",
};
const MAX_DOTS = 14;

/** 残りの Inbox（このカードを含む）。1枚＝1つの印で、色はカードの種類（ホームの輪と同じ）。今のカードは大きく */
function Remaining({ cards, current }: { cards: Card[]; current: string }) {
  const n = cards.length;
  const isCurrent = cards.some((c) => c.key === current);
  const shown = cards.slice(0, MAX_DOTS);
  return (
    <div className="flex items-center gap-2.5 px-4 pt-[max(env(safe-area-inset-top),14px)]" role="status" aria-label={isCurrent ? `残り ${n} 枚（このカードを含む）` : `Inbox ${n} 枚`}>
      <div className="flex min-w-0 flex-1 items-center gap-1" aria-hidden="true">
        {shown.map((c) => (
          <span
            key={c.key}
            className={`flex-none rounded-full transition-all duration-300 ${c.key === current ? "h-2.5 w-5" : "size-2"}`}
            style={{ background: DOT[c.kind], outline: c.key === current ? "2px solid var(--color-ink)" : undefined, outlineOffset: 1 }}
          />
        ))}
        {n > MAX_DOTS && <span className="flex-none text-[11px] text-mute">+{n - MAX_DOTS}</span>}
      </div>
      <span className="flex-none text-xs font-bold tabular-nums text-ink-2">{isCurrent ? (n === 1 ? "これで最後" : `残り ${n} 枚`) : n ? `Inbox ${n} 枚` : "Inbox なし"}</span>
    </div>
  );
}

/** カードが無いとき: 次のカードがあればそこへ、無ければホームへ */
function NextOrHome({ snap }: { snap: Snapshot }) {
  const first = snap.cards[0];
  return first ? (
    <a href={`#/card/${encodeURIComponent(first.key)}`} className="rounded-pill bg-ink px-5 py-3 text-sm font-bold text-paper no-underline">次のカードへ（残り {snap.cards.length} 枚）</a>
  ) : (
    <a href="#/" className="rounded-pill border border-line-2 px-5 py-3 text-sm">ホームへ</a>
  );
}

const SNOOZES: { id: SnoozeKind; label: string }[] = [
  { id: "3h", label: "3時間" },
  { id: "morning", label: "明日の朝" },
  { id: "week", label: "来週" },
];
const laterOption = (card: Card) => card.options.find((o) => o.id === "later");

/** 下の1列（あとで・完了・不要）に並べる選択肢。並びはこの順で、中央の「完了」だけを光らせる */
const BOTTOM_RANK: Record<string, number> = { later: 0, ok: 1, complete: 1, done: 1, dismiss: 2, archive: 2 };
const isDoneOption = (o: CardOption) => BOTTOM_RANK[o.id] === 1;
/** 選択肢を、上に積むもの（AI の選択肢など）と下の1列に分ける */
export function splitOptions(options: CardOption[]): { main: CardOption[]; bottom: CardOption[] } {
  return {
    main: options.filter((o) => !(o.id in BOTTOM_RANK)),
    bottom: options.filter((o) => o.id in BOTTOM_RANK).sort((x, y) => BOTTOM_RANK[x.id] - BOTTOM_RANK[y.id]),
  };
}

/** 下の1列の1つ分。「完了」は黄色に光らせる。「あとで」は長押しで、伏せる長さを選べる */
function BottomOption({ o, busy, onChoose, onLong }: { o: CardOption; busy: boolean; onChoose: () => void; onLong?: () => void }) {
  const press = useLongPress(() => onLong?.());
  const glow = isDoneOption(o);
  return (
    <button
      {...(onLong ? press : {})}
      disabled={busy}
      onClick={onChoose}
      title={o.hint}
      className={`gh-nocallout flex min-h-[52px] items-center justify-center rounded-pill border px-2 text-[15px] font-bold disabled:opacity-50 ${
        glow
          ? "border-transparent bg-approve text-on-approve shadow-[0_0_18px_3px_color-mix(in_srgb,var(--color-approve)_55%,transparent)]"
          : "border-line text-mute"
      }`}
    >
      {o.label}
    </button>
  );
}

export function CardView({ snap, cardKey }: { snap: Snapshot | null; cardKey: string }) {
  const [busy, setBusy] = useState(false);
  const [laterOpen, setLaterOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  /** 押したら、もう判断済みだった */
  const [stale, setStale] = useState(false);

  // 伏せているカードも開ける（並びは Inbox のあと）
  const cards = [...(snap?.cards ?? []), ...(snap?.snoozed ?? [])];
  const idx = cards.findIndex((c) => c.key === cardKey);
  const card = idx >= 0 ? cards[idx] : null;

  useEffect(() => {
    setError(null);
    setDone(null);
    setStale(false);
  }, [cardKey]);

  // 判断のあと次のカードへ移るとき、その時点の一覧で選ぶ（setTimeout の中で古い一覧を見ない）
  const snapRef = useRef(snap);
  snapRef.current = snap;

  const present = !!card;
  useEffect(() => {
    if (present) markSeen(cardKey);
  }, [cardKey, present]);

  /** 一覧を取り直しても無かったカード（ok=取り直しがサーバーから取れたか） */
  const [gone, setGone] = useState<{ key: string; ok: boolean }>({ key: "", ok: false });
  const haveSnap = !!snap;
  useEffect(() => {
    if (!haveSnap || present || isHiddenCard(cardKey)) return;
    let alive = true;
    void refreshSnapshot().then((ok) => alive && setGone({ key: cardKey, ok }));
    return () => {
      alive = false;
    };
  }, [cardKey, haveSnap, present]);
  // 取り直した一覧にも無い: 次のカードへ（履歴は積まない。戻るで無いカードに戻らない）
  useEffect(() => {
    if (present || gone.key !== cardKey || !gone.ok || done || stale || isHiddenCard(cardKey)) return;
    toast("そのカードは、もう判断済みでした");
    location.replace(nextHref());
  }, [present, gone, cardKey]);

  /**
   * 判断したあとに開くカード: 今のカードの次（3枚目を判断したら、繰り上がった新しい3枚目＝前の4枚目）。
   * 最後のカードなら1つ前、無ければホームへ。伏せたカードは Inbox のあとに並ぶ
   */
  const nextHref = (key = cardKey) => {
    const s = snapRef.current;
    const list = [...(s?.cards ?? []), ...(s?.snoozed ?? [])];
    const i = list.findIndex((c) => c.key === key);
    const after = i < 0 ? list : [...list.slice(i + 1), ...list.slice(0, i).reverse()];
    // 伏せたカードには飛ばない（Inbox が残っていれば Inbox を先に）
    const live = new Set((s?.cards ?? []).map((c) => c.key));
    const pick = after.find((c) => live.has(c.key)) ?? null;
    return pick ? `#/card/${encodeURIComponent(pick.key)}` : "#/";
  };
  const next = () => {
    location.hash = nextHref();
  };

  /** 選ぶときに添えるコメント（どの選択肢でもタスクの記録に残る） */
  const [note, setNote] = useState("");
  useEffect(() => setNote(""), [cardKey]);

  const choose = (o: CardOption, snooze?: SnoozeKind) => {
    if (o.needsText) {
      setError("この選択肢は使えなくなりました");
      return;
    }
    setError(null);
    const z = SNOOZES.find((x) => x.id === snooze);
    // 返事を待たずにすぐ次のカードへ（送るのは裏で。失敗したらカードを列に戻して知らせる）
    const key = cardKey;
    const title = card?.title ?? "";
    const to = nextHref(key);
    if (o.id !== "later") hideCard(key);
    location.hash = to;
    toast(z ? `${z.label}まで伏せた` : `「${o.label}」で返した`);
    act(key, o.id, note.trim(), snooze)
      .then((r) => {
        if (r === "queued") toast("オフラインです。つながったら送ります");
        else void refreshSnapshot();
      })
      .catch((e) => {
        refreshSnapshot();
        // 別の端末・通知のボタンで、もう判断されていた: そのまま
        if (e instanceof ActFailed && e.status === 404) return;
        unhideCard(key);
        toast(`「${title.slice(0, 20)}」を送れませんでした: ${e instanceof Error ? e.message : String(e)}`, "error");
      });
  };

  /** 判断せずに前後のカードへ（端まで行ったら反対の端へ）。履歴を積まないので、戻るでカードの列を出られる */
  const canMove = cards.length > 1 && !busy && !done;
  const move = (d: 1 | -1) => {
    if (!canMove || idx < 0) return;
    location.replace(`#/card/${encodeURIComponent(cards[(idx + d + cards.length) % cards.length].key)}`);
  };
  /** 本文の左右を押すと移動。リンクや入力欄・文字を選んでいるとき、書きかけがあるときは動かない */
  const tapSide = (e: MouseEvent<HTMLDivElement>) => {
    if (e.target instanceof Element && e.target.closest("a, button, input, textarea, label, select")) return;
    if (getSelection()?.toString()) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left) / box.width;
    if (x < 0.34) move(-1);
    else if (x > 0.66) move(1);
  };
  const moveRef = useRef(move);
  moveRef.current = move;
  // キーボードの ← →
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]")) return;
      if (e.key === "ArrowLeft") moveRef.current(-1);
      else if (e.key === "ArrowRight") moveRef.current(1);
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, []);

  if (!snap) {
    return <AmoebaLoader />;
  }

  // 無いカードを開いても行き止まりの画面にしない。まず今の一覧を取り直し（前回の写しが古いだけかもしれない）、
  // それでも無ければ判断済み。次のカード（無ければホーム）へ静かに移る
  if (!card && !done && !stale && !isHiddenCard(cardKey) && gone.key !== cardKey) return <AmoebaLoader />;

  if (!card) {
    return (
      <div className="mx-auto flex h-full max-w-[520px] flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="text-mute">{done ? `「${done}」で返しました` : stale ? "このカードは、もう判断済みでした。次へ移ります" : "このカードは判断済みか、もう無くなっています。"}</p>
        {!done && !stale && <NextOrHome snap={snap} />}
      </div>
    );
  }

  const p = profileOf(snap!.agents, card.agent);
  const { main, bottom } = splitOptions(card.options);
  return (
    <div className="mx-auto flex h-full max-w-[520px] flex-col md:max-w-[760px] lg:grid lg:max-w-[1180px] lg:grid-cols-[minmax(0,1fr)_400px] lg:grid-rows-[auto_auto_minmax(0,1fr)] lg:gap-x-10">
      <div className="lg:col-span-2"><Remaining cards={snap.cards} current={card.key} /></div>
      <div className="flex items-center gap-2.5 px-4 py-3 lg:col-span-2">
        <Avatar p={p} size={34} />
        <div className="flex flex-col">
          <div className="text-sm font-bold">{p.name}</div>
          <div className="text-xs text-mute">{ago(card.createdAt)}{card.taskId ? ` · ${card.taskId}` : ""}{card.snoozedUntil ? ` · あとで（${new Date(card.snoozedUntil).getHours()}:${String(new Date(card.snoozedUntil).getMinutes()).padStart(2, "0")} まで伏せ中）` : ""}</div>
        </div>
        <div className="ml-auto flex flex-none items-center">
          {cards.length > 1 && (
            <>
              <button onClick={() => move(-1)} disabled={!canMove} aria-label="前のカードへ（判断はしない）" className="flex size-11 items-center justify-center text-[22px] leading-none text-ink-2 disabled:opacity-30">‹</button>
              <button onClick={() => move(1)} disabled={!canMove} aria-label="次のカードへ（判断はしない）" className="flex size-11 items-center justify-center text-[22px] leading-none text-ink-2 disabled:opacity-30">›</button>
            </>
          )}
          <a href="#/" aria-label="閉じる" className="flex size-11 items-center justify-center"><Icon name="close" /></a>
        </div>
      </div>

      <div onClick={tapSide} className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto overflow-x-hidden px-[22px] pt-4 [overflow-wrap:anywhere] lg:pb-8">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-pill px-3 py-1 text-xs font-bold ${BADGE[card.kind]}`}>{card.statusLabel}</span>
          <span className="flex flex-wrap items-center gap-1.5"><TaskBadges ids={refsIn(card.title, card.body, card.ref ?? "")} /></span>
          {(card.appTaskId ?? card.recordTaskId) && (
            <a
              href={`#/todo/${card.appTaskId ?? card.recordTaskId}`}
              title="タスクを開く（期日・プロジェクト・親子・記録）"
              className="ml-auto flex items-center gap-1 rounded-pill border border-line-2 px-3 py-1 font-mono text-xs text-ink-2 no-underline hover:border-ink"
            >
              {card.recordRef ? <CopyRef text={card.recordRef} /> : `#${card.appTaskId ?? card.recordTaskId}`}
              <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
            </a>
          )}
        </div>
        {card.parent && (
          <a href={`#/todo/${card.parent.id}`} className="-mt-2 flex min-w-0 items-center gap-1.5 text-[12.5px] text-mute no-underline hover:text-ink">
            <span className="flex-none">↑</span>
            <span className="flex-none font-mono">{card.parent.ref ? <CopyRef text={card.parent.ref} /> : `#${card.parent.id}`}</span>
            <span className="truncate">{card.parent.title}</span>
            <span className="flex-none">の子</span>
          </a>
        )}
        <h1 className="m-0 text-[26px] font-bold leading-snug">{card.title}</h1>
        {(card.ref || card.url || card.source) && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-2">
            {card.source && <span className="rounded-pill bg-chip px-2.5 py-1 font-mono">{SOURCE[card.source] ?? card.source}</span>}
            {card.ref && <span className="rounded-pill border border-line px-2.5 py-1 font-mono">{card.ref}</span>}
            {card.url && <IconButton name="external" label="元を開く" href={card.url} external tone="chip" size={16} className="text-blue" />}
          </div>
        )}
        {card.proposals && card.proposals.length > 0 && (
          <div className="flex flex-col gap-1 rounded-xl border border-lime-line bg-lime-soft px-3 py-2.5 text-[13px]">
            <span className="text-[11px] font-semibold text-lime-ink">{p.name}の提案</span>
            <span className="font-bold">{card.proposals.join(" ／ ")}</span>
          </div>
        )}
        {card.body && (
          <p className={`m-0 whitespace-pre-wrap text-[15px] leading-7 text-ink-2 ${card.kind === "permission" ? "font-mono text-[13px]" : ""}`}>
            {card.body}
          </p>
        )}
      </div>

      {/* 広い画面: 返事と選択肢は右の列（本文を読みながら選べる） */}
      <div className="flex flex-col gap-2.5 p-4 pb-[max(env(safe-area-inset-bottom),18px)] lg:self-start lg:pt-4">
        {error && <div className="rounded-xl bg-orange/10 px-3 py-2 text-sm text-orange-ink" role="alert">{error}</div>}
        {done ? (
          <div className="flex min-h-[52px] items-center justify-center rounded-pill bg-lime-soft text-[15px] font-bold text-lime-ink">
            「{done}」で{p.name}に返しました
          </div>
        ) : (
          <>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              placeholder="コメント（任意。選んだ内容といっしょにタスクに残ります）"
              aria-label="コメント"
              className="w-full resize-none rounded-xl border border-line-2 bg-transparent px-3 py-2 text-[14px] outline-none focus:border-ink"
            />
            {main.map((o) => (
              <button
                key={o.id}
                disabled={busy}
                onClick={() => choose(o)}
                className={`flex min-h-[52px] flex-col items-center justify-center rounded-pill border py-1.5 text-[15px] font-bold disabled:opacity-50 ${TONE[o.tone]}`}
              >
                {o.label}
                {o.hint && <span className="text-[11px] font-normal opacity-70">{o.hint}</span>}
              </button>
            ))}
            {/* 下の1列: あとで・完了・不要。完了を中央で黄色に光らせる */}
            {bottom.length > 0 && (
              <div className={`grid gap-2 ${bottom.length >= 3 ? "grid-cols-3" : bottom.length === 2 ? "grid-cols-2" : "grid-cols-1"}`}>
                {bottom.map((o) => (
                  <BottomOption key={o.id} o={o} busy={busy} onChoose={() => choose(o)} onLong={o.id === "later" ? () => setLaterOpen(true) : undefined} />
                ))}
              </div>
            )}
            {laterOpen && laterOption(card) && (
              <div className="gh-toast flex gap-2" role="group" aria-label="伏せる長さ">
                {SNOOZES.map((z) => (
                  <button
                    key={z.id}
                    disabled={busy}
                    onClick={() => {
                      setLaterOpen(false);
                      void choose(laterOption(card)!, z.id);
                    }}
                    className="min-h-11 flex-1 rounded-pill border border-line-2 text-[13.5px] font-semibold text-ink-2 disabled:opacity-50"
                  >
                    {z.label}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
