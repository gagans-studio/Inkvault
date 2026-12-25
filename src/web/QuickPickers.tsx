// タスクのすぐ追加の欄で使う、プロジェクトと期限の選択ポップアップ（ブラウザ標準の select・日付入力は使わない）。
import { useState } from "react";
import { DUE_PRESETS, monthGrid, weekdayOf } from "../shared/due-presets";
import { localDay } from "../shared/time";
import { FolderIcon } from "./memo-light";
import { Glyph, Sheet, SheetCard } from "./sheet";

const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}（${WEEK[weekdayOf(d)]}）`;

const ROW = "flex min-h-12 w-full items-center gap-3 px-4 text-left text-[14.5px] text-ink hover:bg-chip/60";

/** プロジェクトを選ぶ。選ぶとすぐ閉じる */
export function ProjectSheet({ projects, value, onPick, onClose }: { projects: string[]; value: string; onPick: (p: string) => void; onClose: () => void }) {
  const choose = (p: string) => {
    onPick(p);
    onClose();
  };
  return (
    <Sheet label="プロジェクトを選ぶ" onClose={onClose}>
      <SheetCard>
        <div className="px-4 pb-1 pt-3.5 text-[12px] font-semibold text-mute">プロジェクト</div>
        <ul role="listbox" aria-label="プロジェクト" className="m-0 max-h-[52vh] list-none overflow-y-auto p-0 pb-1.5">
          {[["", "プロジェクトなし"], ...projects.map((p) => [p, p])].map(([p, label]) => (
            <li key={p} role="option" aria-selected={p === value}>
              <button onClick={() => choose(p)} className={`${ROW} ${p === value ? "font-semibold" : ""}`}>
                <span className="flex-none text-mute">
                  <FolderIcon size={16} />
                </span>
                <span className="min-w-0 flex-1 truncate">{label}</span>
                {p === value && <Glyph name="check" size={18} />}
              </button>
            </li>
          ))}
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
