// ホームのプロジェクトの絞り込み。絵文字つきで、ネストは束に畳む（仕事/A社 は、「仕事」を選んだときだけ下の段に出る）。
// 束の名前を選ぶと、その下のプロジェクトも全部入る（サーバーの絞り込みと同じ）
import { TAG_SEP } from "../shared/tag-path";
import { ProjectGlyph, useProjectEmojis } from "./memo-light";
import { type TagNode, tagTree } from "./tag-tree";

/** 束も含めた、その下のタスクの数 */
const sum = (n: TagNode, counts: ReadonlyMap<string, number>): number => (counts.get(n.path) ?? 0) + n.children.reduce((s, c) => s + sum(c, counts), 0);

/** 選んでいる場所に沿って、見せる段を並べる（先頭が最上位の段、続きは選んだ束の中身） */
export function chipLevels(names: string[], value: string | null): TagNode[][] {
  let level = tagTree(names);
  const rows: TagNode[][] = [level];
  const parts = value ? value.split(TAG_SEP) : [];
  let path = "";
  for (const part of parts) {
    path = path ? `${path}${TAG_SEP}${part}` : part;
    const hit = level.find((n) => n.path === path);
    if (!hit || hit.children.length === 0) break;
    level = hit.children;
    rows.push(level);
  }
  return rows;
}

export function ProjectChips({ names, counts, total, value, onChange }: { names: string[]; counts: ReadonlyMap<string, number>; total: number | null; value: string | null; onChange: (p: string | null) => void }) {
  const emojis = useProjectEmojis();
  const chip = (on: boolean, within: boolean) =>
    `flex h-8 flex-none items-center gap-1 whitespace-nowrap rounded-pill border px-3 text-[12.5px] ${on ? "border-ink bg-ink font-semibold text-paper" : within ? "border-ink font-semibold text-ink" : "border-line text-ink-2 hover:border-ink"}`;
  const levels = chipLevels(names, value);
  // 2段目以降の「戻る」は、ひとつ上の束を選ぶこと
  const parentOf = (path: string) => (path.includes(TAG_SEP) ? path.slice(0, path.lastIndexOf(TAG_SEP)) : null);
  return (
    <div className="flex flex-col gap-1.5 pb-2 pt-1" role="group" aria-label="プロジェクトで絞る">
      {levels.map((row, li) => (
        <div key={li} className="flex gap-1.5 overflow-x-auto px-4 [scrollbar-width:none]" style={{ paddingLeft: 16 + li * 12 }}>
          {li === 0 && (
            <button aria-pressed={value === null} onClick={() => onChange(null)} className={chip(value === null, false)}>
              すべて{total !== null && <span className="text-[11px] opacity-70 tabular-nums">{total}</span>}
            </button>
          )}
          {row.map((n) => {
            const on = value === n.path;
            const within = !on && !!value && value.startsWith(n.path + TAG_SEP);
            const folded = n.children.length > 0;
            return (
              <button key={n.path} aria-pressed={on} aria-expanded={folded ? on || within : undefined} onClick={() => onChange(on ? parentOf(n.path) : n.path)} className={chip(on, within)}>
                {(emojis[n.path] || folded) && <ProjectGlyph emoji={emojis[n.path]} size={13} />}
                {n.label}
                <span className="text-[11px] opacity-70 tabular-nums">{sum(n, counts)}</span>
                {folded && !on && !within && <span aria-hidden="true" className="text-[10px] opacity-60">▸</span>}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
