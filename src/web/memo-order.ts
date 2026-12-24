// メモ一覧の並び替えと絞り込み（端末側）。サーバーの一覧（プロジェクト・タグ・アーカイブ・検索）の上に重ねる。
import type { MemoSummary } from "../shared/types";

export type MemoSort = "updated-desc" | "updated-asc" | "created-desc" | "created-asc" | "title-asc";

export const DEFAULT_SORT: MemoSort = "updated-desc";

export const SORTS: { id: MemoSort; label: string }[] = [
  { id: "updated-desc", label: "更新が新しい順" },
  { id: "updated-asc", label: "更新が古い順" },
  { id: "created-desc", label: "作成が新しい順" },
  { id: "created-asc", label: "作成が古い順" },
  { id: "title-asc", label: "題名順" },
];

export const isMemoSort = (v: unknown): v is MemoSort => SORTS.some((s) => s.id === v);

export interface MemoFilter {
  pinned: boolean;
  secret: boolean;
  /** 書き手（空なら絞らない） */
  author: string | null;
}

export const NO_FILTER: MemoFilter = { pinned: false, secret: false, author: null };

export const filterCount = (f: MemoFilter) => Number(f.pinned) + Number(f.secret) + Number(f.author !== null);

export function filterMemos(memos: MemoSummary[], f: MemoFilter): MemoSummary[] {
  return memos.filter((m) => (!f.pinned || !!m.pinned) && (!f.secret || !!m.secret) && (f.author === null || m.author === f.author));
}

/** 並べ替える（元の配列は変えない）。作成順は id の大小（id は作った順に増える）。同じ値は更新が新しい方を先に */
export function sortMemos(memos: MemoSummary[], sort: MemoSort): MemoSummary[] {
  const by: Record<MemoSort, (a: MemoSummary, b: MemoSummary) => number> = {
    "updated-desc": (a, b) => b.updatedAt - a.updatedAt,
    "updated-asc": (a, b) => a.updatedAt - b.updatedAt,
    "created-desc": (a, b) => b.id - a.id,
    "created-asc": (a, b) => a.id - b.id,
    "title-asc": (a, b) => a.title.localeCompare(b.title, "ja"),
  };
  return [...memos].sort((a, b) => by[sort](a, b) || b.updatedAt - a.updatedAt || b.id - a.id);
}
