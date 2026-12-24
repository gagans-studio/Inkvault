import { describe, expect, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { MemoStore } from "../src/server/memos";
import { ProjectError, ProjectStore } from "../src/server/projects";
import { TaskStore } from "../src/server/tasks";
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

describe("プロジェクトの束（仕事/A社）", () => {
  test("束の名前を選ぶと、その下のプロジェクトも入る（サーバー・端末・基準で同じ）", async () => {
    expect(facetMatches({ project: "仕事/A社", tags: [] }, { projects: ["仕事"] })).toBe(true);
    expect(facetMatches({ project: "仕事", tags: [] }, { projects: ["仕事"] })).toBe(true);
    expect(facetMatches({ project: "仕事場", tags: [] }, { projects: ["仕事"] })).toBe(false);
    expect(facetMatches({ project: "仕事/A社", tags: [] }, { projects: ["仕事/B社"] })).toBe(false);
    const store = new MemoStore(new Store(":memory:").db);
    const made = ["仕事/A社", "仕事/B社", "仕事", "仕事場", "私用"].map((p, i) => store.create({ title: p, project: p } as never, "app", 1000 + i));
    const all = made.map((m) => memo(m.id, { title: m.title, project: m.project, updatedAt: m.updatedAt }));
    const db = createIdb(new IDBFactory());
    for (const m of all) await db.putMemo(m);
    for (const o of [{ projects: ["仕事"] }, { projects: ["仕事/A社", "私用"] }, { projects: ["仕事場"] }] as LocalListOptions[]) {
      const ids = (xs: { id: number }[]) => xs.map((m) => m.id);
      const base = ids(localList(all, o, LIST_LIMIT).memos);
      expect(ids(store.list(o as never).memos)).toEqual(base);
      expect(ids((await db.listLocal(o)).memos)).toEqual(base);
    }
    expect(store.list({ projects: ["仕事"] } as never).memos.map((m) => m.title).sort()).toEqual(["仕事", "仕事/A社", "仕事/B社"]);
  });

  test("束ごとの名前の付け替え: 中も付いていく・名前がぶつかるなら断る・自分の中へは移せない", () => {
    const store = new Store(":memory:");
    const memos = new MemoStore(store.db);
    const projects = new ProjectStore(store.db, memos, new TaskStore(store.db));
    const a = projects.create({ name: "仕事/A社" });
    projects.create({ name: "仕事/B社/案件" });
    projects.create({ name: "私用" });
    const m = memos.create({ title: "m", project: "仕事/A社" } as never, "app");
    projects.renameBundle("仕事", "会社");
    expect(projects.all().map((p) => p.name)).toEqual(["会社/A社", "会社/B社/案件", "私用"]);
    expect(memos.get(m.id)?.project).toBe("会社/A社"); // メモはプロジェクトの番号で結ぶので、名前が変わっても付いていく
    expect(projects.get(a.id)?.name).toBe("会社/A社");
    expect(() => projects.renameBundle("会社", "私用")).not.toThrow(); // 私用 という名前はそのまま、中だけ 私用/A社 になる
    expect(() => projects.renameBundle("私用", "私用/中")).toThrow(ProjectError); // 自分の中へは移せない
    projects.create({ name: "X/A社" });
    expect(() => projects.renameBundle("私用", "X")).toThrow(ProjectError); // X/A社 とぶつかる
    expect(projects.all().map((p) => p.name).sort()).toEqual(["X/A社", "私用", "私用/A社", "私用/B社/案件"]); // 失敗したときは1つも変わらない
  });
});
