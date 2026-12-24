import { describe, expect, test } from "bun:test";
import type { MemoSummary } from "../src/shared/types";
import { filterCount, filterMemos, NO_FILTER, sortMemos } from "../src/web/memo-order";

const m = (id: number, title: string, updatedAt: number, extra: Partial<MemoSummary> = {}): MemoSummary => ({ id, title, excerpt: "", project: null, tags: [], parentId: null, updatedAt, archived: false, ...extra });
const memos = [m(1, "う", 300), m(2, "あ", 100, { pinned: true, author: "app" }), m(3, "い", 200, { secret: true, author: "reki" })];

describe("メモの並び替え", () => {
  test("更新順・作成順・題名順", () => {
    const ids = (s: Parameters<typeof sortMemos>[1]) => sortMemos(memos, s).map((x) => x.id);
    expect(ids("updated-desc")).toEqual([1, 3, 2]);
    expect(ids("updated-asc")).toEqual([2, 3, 1]);
    expect(ids("created-desc")).toEqual([3, 2, 1]);
    expect(ids("created-asc")).toEqual([1, 2, 3]);
    expect(ids("title-asc")).toEqual([2, 3, 1]);
  });
  test("元の配列は変えない", () => {
    const before = memos.map((x) => x.id);
    sortMemos(memos, "title-asc");
    expect(memos.map((x) => x.id)).toEqual(before);
  });
});

describe("メモの絞り込み", () => {
  test("ピン留め・E2EE・書き手", () => {
    expect(filterMemos(memos, NO_FILTER)).toHaveLength(3);
    expect(filterMemos(memos, { ...NO_FILTER, pinned: true }).map((x) => x.id)).toEqual([2]);
    expect(filterMemos(memos, { ...NO_FILTER, secret: true }).map((x) => x.id)).toEqual([3]);
    expect(filterMemos(memos, { ...NO_FILTER, author: "reki" }).map((x) => x.id)).toEqual([3]);
    expect(filterMemos(memos, { pinned: true, secret: true, author: null })).toEqual([]);
  });
  test("効いている絞り込みの数", () => {
    expect(filterCount(NO_FILTER)).toBe(0);
    expect(filterCount({ pinned: true, secret: false, author: "app" })).toBe(2);
  });
});
