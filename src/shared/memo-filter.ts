// メモ一覧の「プロジェクト・タグ」の絞り込み。サーバー（SQL）と端末の写し（JS）で同じ結果になる基準。
// プロジェクトは「どれか」（1つのメモは1つのプロジェクトにしか入らないので、AND は意味がない。"" は未仕訳）。
// タグは and（選んだタグを全部持つ）／or（どれかを持つ）。プロジェクトとタグの両方を選んだときは、両方を満たすものだけ。
import { tagMatches } from "./tag-path";

export type TagMode = "and" | "or";

export interface FacetFilter {
  projects?: string[];
  tags?: string[];
  tagMode?: TagMode;
}

export const MAX_FACET_VALUES = 20;

export function facetMatches(m: { project: string | null; tags: string[] }, f: FacetFilter): boolean {
  const projects = f.projects ?? [];
  if (projects.length && !projects.some((p) => (p === "" ? !m.project : m.project === p))) return false;
  const tags = f.tags ?? [];
  if (!tags.length) return true;
  const has = (t: string) => m.tags.some((x) => tagMatches(x, t));
  return f.tagMode === "or" ? tags.some(has) : tags.every(has);
}
