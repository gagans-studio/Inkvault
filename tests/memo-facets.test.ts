import { describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { MemoStore } from "../src/server/memos";
import { Store } from "../src/server/store";
import { facetMatches } from "../src/shared/memo-filter";
import type { Memo } from "../src/shared/types";
import { createIdb, LIST_LIMIT } from "../src/web/memo-idb";
import { type LocalListOptions, localList } from "../src/web/memo-sync";

const memo = (id: number, p: Partial<Memo> = {}): Memo => ({ id, title: `題${id}`, body: "", project: null, tags: [], parentId: null, author: "app", createdAt: 1, updatedAt: id, archivedAt: null, pinnedAt: null, ...p });

describe("プロジェクト・タグの絞り込み（AND / OR）", () => {
  test("facetMatches: プロジェクトはどれか、タグは AND / OR、両方選ぶと両方に当てはまるもの", () => {
    const m = { project: "A", tags: ["旅", "宿/予約"] };
    expect(facetMatches(m, {})).toBe(true);
    expect(facetMatches(m, { projects: ["B", "A"] })).toBe(true);
    expect(facetMatches(m, { projects: ["B"] })).toBe(false);
    expect(facetMatches({ project: null, tags: [] }, { projects: [""] })).toBe(true);
    expect(facetMatches(m, { projects: ["", "B"] })).toBe(false);
    expect(facetMatches(m, { tags: ["旅", "宿"] })).toBe(true); // 宿 は 宿/予約 を含む
    expect(facetMatches(m, { tags: ["旅", "食"] })).toBe(false);
    expect(facetMatches(m, { tags: ["旅", "食"], tagMode: "or" })).toBe(true);
    expect(facetMatches(m, { tags: ["食", "酒"], tagMode: "or" })).toBe(false);
    expect(facetMatches(m, { projects: ["A"], tags: ["食"], tagMode: "or" })).toBe(false);
  });

  test("サーバー（SQL）・基準の localList・端末の保存（IndexedDB）が同じ結果になる", async () => {
    const store = new MemoStore(new Store(":memory:").db);
    const seeds = [
      { title: "a", project: "P1", tags: ["旅", "宿"] },
      { title: "b", project: "P2", tags: ["旅"] },
      { title: "c", tags: ["宿/予約"] },
      { title: "d", project: "P1", tags: [] },
      { title: "e", project: "P3", tags: ["食", "旅"] },
    ];
    const made = seeds.map((x, i) => store.create(x as never, "app", 1000 + i));
    const all = made.map((m) => memo(m.id, { title: m.title, project: m.project, tags: m.tags, updatedAt: m.updatedAt }));
    const db = createIdb(new IDBFactory());
    for (const m of all) await db.putMemo(m);
    const cases: LocalListOptions[] = [
      { tags: ["旅", "宿"] },
      { tags: ["旅", "宿"], tagMode: "or" },
      { tags: ["宿"] },
      { projects: ["P1", "P2"] },
      { projects: ["", "P3"] },
      { projects: ["P1"], tags: ["旅", "食"], tagMode: "or" },
      { projects: ["P2"], tags: ["食"] },
    ];
    for (const o of cases) {
      const ids = (xs: { id: number }[]) => xs.map((m) => m.id);
      const base = ids(localList(all, o, LIST_LIMIT).memos);
      expect(ids(store.list(o as never).memos)).toEqual(base);
      expect(ids((await db.listLocal(o)).memos)).toEqual(base);
    }
    expect(store.list({ tags: ["旅", "宿"] } as never).memos.map((m) => m.title)).toEqual(["a"]);
    expect(store.list({ tags: ["旅", "宿"], tagMode: "or" } as never).memos.map((m) => m.title).sort()).toEqual(["a", "b", "c", "e"]);
  });
});
