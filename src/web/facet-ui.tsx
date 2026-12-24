// 一覧の「並び替え」「絞り込み」のメニューの部品。メモとタスクで共通（プロジェクトは「/」の束、タグは AND / OR）。
import { type ReactNode, useState } from "react";
import { FolderIcon, ProjectGlyph, TagIcon, useProjectEmojis } from "./memo-light";
import { type TagNode, tagTree } from "./tag-tree";
import { Glyph } from "./sheet";
import type { TagMode } from "../shared/memo-filter";

export const Chevron = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
);

/** 絞り込みメニューの中の「プロジェクト」。「/」で束ねた木。束を選ぶと、その下のプロジェクトも入る（どれか） */
export function ProjectPanel({ list, projects, toggle }: { list: { projects: { name: string; count: number }[] }; projects: string[]; toggle: (p: string) => void }) {
  const emojis = useProjectEmojis();
  const counts = new Map(list.projects.map((p) => [p.name, p.count]));
  const names = [...list.projects.map((p) => p.name), ...projects.filter((p) => p && !counts.has(p))];
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const flip = (path: string) =>
    setClosed((c) => {
      const n = new Set(c);
      if (n.has(path)) n.delete(path);
      else n.add(path);
      return n;
    });
  /** 束（またはその下）の件数。束の名前そのものが付いたメモも含む */
  const under = (n: TagNode): number => (counts.get(n.path) ?? 0) + n.children.reduce((s, c) => s + under(c), 0);
  const walk = (n: TagNode, depth: number): ReactNode => {
    const on = projects.includes(n.path);
    const folder = n.children.length > 0;
    const open = !closed.has(n.path);
    return (
      <div key={n.path}>
        <div className="flex items-center" style={{ paddingLeft: depth * 14 }}>
          <button role="menuitemcheckbox" aria-checked={on} onClick={() => toggle(n.path)} className={`${ROW} min-w-0 flex-1`}>
            {folder ? <FolderIcon size={14} /> : <ProjectGlyph emoji={emojis[n.path]} />}
            <span className="min-w-0 flex-1 truncate" title={n.path}>{n.label}</span>
            <span className="flex-none text-[11px] tabular-nums text-mute">{under(n)}</span>
            <span className="w-4 flex-none">{on && <Glyph name="check" size={16} />}</span>
          </button>
          {folder && (
            <button type="button" onClick={() => flip(n.path)} aria-expanded={open} aria-label={`束 ${n.path} を${open ? "閉じる" : "開く"}`} className="mr-1 flex size-8 flex-none items-center justify-center rounded-lg text-mute hover:bg-chip">
              <span className={`transition-transform ${open ? "rotate-90" : ""}`}><Chevron /></span>
            </button>
          )}
        </div>
        {folder && open && n.children.map((c) => walk(c, depth + 1))}
      </div>
    );
  };
  return (
    <div role="group" aria-label="プロジェクト">
      <div className="px-4 pb-1 pt-1 text-[11px] text-mute">どれか。束を選ぶと、中のプロジェクトも入る</div>
      {tagTree(names).map((n) => walk(n, 0))}
      <button role="menuitemcheckbox" aria-checked={projects.includes("")} onClick={() => toggle("")} className={ROW}>
        <span className="w-[14px] flex-none" />
        <span className="flex-1">未仕訳</span>
        <span className="w-4 flex-none">{projects.includes("") && <Glyph name="check" size={16} />}</span>
      </button>
    </div>
  );
}

/** 絞り込みメニューの中の「タグ」。「すべて含む（AND）」と「どれか（OR）」を切り替える */
export function TagPanel({ list, tags, mode, toggle, setMode }: { list: { tags: { name: string; count: number }[] }; tags: string[]; mode: TagMode; toggle: (t: string) => void; setMode: (m: TagMode) => void }) {
  const maxCount = Math.max(1, ...list.tags.map((t) => t.count));
  const weight = (n: number) => Math.max(0, Math.min(1, maxCount <= 1 ? 0.5 : Math.log(n) / Math.log(maxCount)));
  // タグ: 白地に細い線の静かなチップ。よく使うタグほど少し大きく・濃く（件数の対数で w は 0〜1）
  const tagChip = (on: boolean, w = 0) =>
    `inline-flex max-w-full items-center gap-1 rounded-lg border px-2 py-[3px] text-left leading-tight transition-colors ${
      on ? "border-ink bg-ink font-semibold text-paper" : `border-line bg-panel hover:border-line-2 hover:text-ink ${w > 0.6 ? "font-medium text-ink" : "text-ink-2"}`
    }`;
  const names = [...list.tags.map((t) => t.name), ...tags.filter((t) => !list.tags.some((x) => x.name === t))];
  return (
    <div role="group" aria-label="タグ" className="pb-2">
      <div className="flex items-center gap-1.5 px-4 pb-1 pt-1 text-[11px] text-mute">
        <TagIcon size={12} />
        <span className="flex-1">{mode === "or" ? "どれかを含む" : "すべてを含む"}</span>
        <span className="flex overflow-hidden rounded-md border border-line" role="radiogroup" aria-label="タグの組み合わせ">
          {([["and", "すべて含む"], ["or", "どれか"]] as const).map(([v, label]) => (
            <button key={v} role="radio" aria-checked={mode === v} onClick={() => setMode(v)} className={`px-2 py-0.5 text-[11px] font-semibold ${mode === v ? "bg-ink text-paper" : "bg-panel text-ink-2 hover:bg-chip"}`}>
              {label}
            </button>
          ))}
        </span>
      </div>
      {names.length === 0 && <div className="px-4 py-3 text-[12.5px] text-mute">タグはまだありません</div>}
      <div className="flex flex-wrap items-center gap-1.5 px-4 pt-1">
        {names.map((name) => {
          const on = tags.includes(name);
          const n = list.tags.find((t) => t.name === name)?.count;
          const w = n === undefined ? 0 : weight(n);
          return (
            <button key={name} role="menuitemcheckbox" aria-checked={on} title={n === undefined ? name : `${name}（${n}）`} className={tagChip(on, w)} style={{ fontSize: 12 + Math.round(w * 3) / 2 }} onClick={() => toggle(name)}>
              <span aria-hidden="true" className={`flex-none ${on ? "opacity-60" : "text-mute"}`}>#</span>
              <span className="min-w-0 truncate">{name}</span>
              {n !== undefined && <span className={`flex-none pl-0.5 text-[10px] font-normal tabular-nums ${on ? "opacity-60" : "text-mute"}`}>{n}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 検索の右のアイコン。押すと下に小さなメニューが開く（外を押すと閉じる） */
export function PopButton({ icon, label, active, dot, wide, children }: { icon: "sort" | "filter"; label: string; active: boolean; dot?: boolean; wide?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative flex-none">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        className={`relative flex h-9 w-9 items-center justify-center rounded-lg ${active ? "bg-ink text-paper" : "bg-chip text-mute"}`}
      >
        <Glyph name={icon} size={17} />
        {dot && <span aria-hidden="true" className="absolute right-1 top-1 size-2 rounded-full bg-approve ring-1 ring-ink/30" />}
      </button>
      {open && (
        <>
          <button className="fixed inset-0 z-10 cursor-default" aria-label="閉じる" onClick={() => setOpen(false)} />
          <div className={`absolute right-0 top-10 z-20 max-h-[min(70vh,560px)] overflow-y-auto overflow-x-hidden rounded-xl border border-line bg-panel py-1 shadow-xl ${wide ? "w-[300px] max-w-[calc(100vw-24px)]" : "w-56"}`} role="menu" aria-label={label}>
            {children(() => setOpen(false))}
          </div>
        </>
      )}
    </div>
  );
}

export const ROW = "flex w-full items-center gap-2 px-4 py-2.5 text-left text-[13.5px] hover:bg-chip";

