import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";
import { MemoStore } from "../src/server/memos";
import { ProjectPanel, TagPanel } from "../src/web/facet-ui";
import { sortTasks, TASK_SORTS } from "../src/shared/task-sort";
import { TaskSync, type TaskApi, type TaskDb } from "../src/web/task-sync";
import type { AppTask } from "../src/shared/types";

const seed = () => {
  const s = new TaskStore(new Store(":memory:").db);
  const mk = (title: string, o: { project?: string; tags?: string[]; due?: string; status?: "inbox" | "todo" | "doing" | "done" }, at: number) => s.create({ title, ...o }, "app", at);
  mk("a", { project: "仕事/A社", tags: ["旅", "宿"], due: "2026-12-30" }, 1000);
  mk("b", { project: "仕事/B社", tags: ["旅"] }, 2000);
  mk("c", { tags: ["宿/予約"], due: "2026-12-25" }, 3000);
  mk("d", { project: "私用", tags: [] }, 4000);
  mk("e", { project: "仕事", tags: ["食", "旅"], due: "2026-12-26" }, 5000);
  mk("done1", { project: "私用", tags: ["旅"], status: "done" }, 6000);
  return s;
};
const titles = (s: TaskStore, o: Record<string, unknown>) => s.view({ status: ["inbox", "todo", "doing"], ...o } as never).tasks.map((t) => t.title);

describe("タスクの絞り込み（プロジェクト・タグ）: メモと同じ基準", () => {
  test("タグは AND / OR、束の名前（宿）を選ぶと 宿/予約 も入る。終わったものは開いている一覧に出ない", () => {
    const s = seed();
    expect(titles(s, { tags: ["旅", "宿"] }).sort()).toEqual(["a"]);
    expect(titles(s, { tags: ["旅", "宿"], tagMode: "or" }).sort()).toEqual(["a", "b", "c", "e"]);
    expect(titles(s, { tags: ["宿"] }).sort()).toEqual(["a", "c"]);
    expect(titles(s, { tags: ["旅", "食"] })).toEqual(["e"]);
    expect(titles(s, { tag: "旅" }).sort()).toEqual(["a", "b", "e"]); // 古い呼び方（1つ）
  });

  test("プロジェクトは「どれか」（\"\" は未仕訳）。束の名前（仕事）を選ぶと 仕事/A社 も入る。タグと組み合わせると両方を満たすもの", () => {
    const s = seed();
    expect(titles(s, { projects: ["仕事"] }).sort()).toEqual(["a", "b", "e"]);
    expect(titles(s, { projects: ["仕事/A社", "私用"] }).sort()).toEqual(["a", "d"]);
    expect(titles(s, { projects: [""] })).toEqual(["c"]);
    expect(titles(s, { projects: ["仕事"], tags: ["旅", "食"], tagMode: "or" }).sort()).toEqual(["a", "b", "e"]);
    expect(titles(s, { projects: ["私用"], tags: ["旅"] })).toEqual([]);
    expect(titles(s, { project: "私用" })).toEqual(["d"]); // 古い呼び方（1つ）
  });

  test("状態ごとの件数・タグの選び肢も、絞り込みと開いているタスクの件数に合う", () => {
    const s = seed();
    const v = s.view({ tags: ["旅"], projects: ["仕事"] } as never);
    expect(v.counts).toMatchObject({ todo: 3, done: 0 });
    // 選び肢は絞り込みに関係なく、開いているタスクのタグごとの件数（done1 の 旅 は数えない）
    expect(v.tags).toEqual([
      { name: "旅", count: 3 },
      { name: "宿", count: 1 },
      { name: "宿/予約", count: 1 },
      { name: "食", count: 1 },
    ]);
  });
});

describe("タスクの並び替え", () => {
  test("サーバー（SQL）と、端末の写しの基準（sortTasks）が同じ順になる。期日なしは期日順の後ろ", () => {
    const s = seed();
    for (const { id } of TASK_SORTS) {
      const server = s.view({ status: ["todo"], sort: id } as never).tasks;
      expect(sortTasks(server, id).map((t) => t.id)).toEqual(server.map((t) => t.id));
    }
    expect(titles(s, { sort: "due" })).toEqual(["c", "e", "a", "d", "b"]);
    expect(titles(s, { sort: "updated" })).toEqual(["e", "d", "c", "b", "a"]);
    expect(titles(s, { sort: "created" })).toEqual(["e", "d", "c", "b", "a"]);
    expect(titles(s, { sort: "title" })).toEqual(["a", "b", "c", "d", "e"]);
    expect(titles(s, {})).toEqual(titles(s, { sort: "due" })); // 既定は期日順
  });
});

const task = (id: number, o: Partial<AppTask>): AppTask =>
  ({ id, ref: null, parentId: null, tags: [], title: `t${id}`, body: "", kind: "todo", status: "todo", doneReason: null, source: "app", sourceKey: null, url: null, agent: null, propose: [], project: null, due: null, createdBy: "app", kanbanId: null, eventAt: null, decidedAt: null, inboxAt: 0, createdAt: id, updatedAt: id, ...o }) as AppTask;

describe("端末の写し（オフライン）の一覧も、サーバーと同じ結果になる", () => {
  test("プロジェクト・タグ・AND/OR・並び替えが一致する", async () => {
    const s = seed();
    const all = s.view({ status: ["inbox", "todo", "doing"] }).tasks.map((t) => task(t.id, t));
    const db: TaskDb = { allTasks: async () => all, getTask: async () => undefined, putTask: async () => {}, deleteTask: async () => {}, allPending: async () => [], putPending: async () => {}, deletePending: async () => {} };
    const sync = new TaskSync(db, {} as TaskApi, () => 1);
    const cases = [
      { tags: ["旅", "宿"] },
      { tags: ["旅", "宿"], tagMode: "or" as const },
      { tags: ["宿"] },
      { projects: ["仕事"] },
      { projects: ["仕事/A社", "私用"] },
      { projects: [""] },
      { projects: ["仕事"], tags: ["旅", "食"], tagMode: "or" as const },
      { tags: ["旅"], sort: "title" as const },
      { sort: "updated" as const },
    ];
    for (const o of cases) {
      const server = s.view({ status: ["inbox", "todo", "doing"], ...o } as never).tasks.map((t) => t.id);
      const local = (await sync.list({ status: ["inbox", "todo", "doing"], ...o })).tasks.map((t) => t.id);
      expect(local).toEqual(server);
    }
    expect((await sync.list({})).tags?.map((t) => t.name)).toEqual(["旅", "宿", "宿/予約", "食"]);
  });
});

describe("絞り込みメニューのタグ・プロジェクトの選択（メモ・タスク共通の部品）", () => {
  const tags = [
    { name: "旅", count: 5 },
    { name: "宿/予約", count: 1 },
    { name: "宿/温泉", count: 2 },
  ];
  test("選んだタグは aria-checked、AND / OR の切り替えが出る。選び肢の件数が出る", () => {
    const html = renderToStaticMarkup(<TagPanel list={{ tags }} tags={["旅"]} mode="and" toggle={() => {}} setMode={() => {}} />);
    expect(html).toMatch(/role="menuitemcheckbox"[^>]*aria-checked="true"[^>]*title="旅（5）"/);
    expect(html).toMatch(/aria-checked="false"[^>]*title="宿\/予約（1）"/);
    expect(html).toContain("すべてを含む");
    expect(html).toMatch(/role="radio" aria-checked="true"[^>]*>すべて含む/);
    const or = renderToStaticMarkup(<TagPanel list={{ tags }} tags={["旅", "宿/予約"]} mode="or" toggle={() => {}} setMode={() => {}} />);
    expect(or).toContain("どれかを含む");
    expect(or).toMatch(/role="radio" aria-checked="true"[^>]*>どれか/);
  });

  test("タグは「/」の束にまとまり、束だけのものは件数なしで、閉じると中が消える", () => {
    const html = renderToStaticMarkup(<TagPanel list={{ tags }} tags={["宿"]} mode="and" toggle={() => {}} setMode={() => {}} />);
    expect(html).toMatch(/aria-checked="true"[^>]*title="宿"/);
    expect(html).toContain("束 宿 を閉じる");
    expect(html).toMatch(/title="宿\/温泉（2）"/);
    expect(html.indexOf('title="宿"')).toBeLessThan(html.indexOf('title="宿/予約（1）"'));
  });

  test("タグがまだ無いときは、そう出す。一覧に無い（選択中の）タグも選択済みで残る", () => {
    expect(renderToStaticMarkup(<TagPanel list={{ tags: [] }} tags={[]} mode="and" toggle={() => {}} setMode={() => {}} />)).toContain("タグはまだありません");
    expect(renderToStaticMarkup(<TagPanel list={{ tags: [] }} tags={["消えた"]} mode="and" toggle={() => {}} setMode={() => {}} />)).toMatch(/aria-checked="true"[^>]*title="消えた"/);
  });

  test("プロジェクトは「/」の束の木で出て、選んだものと未仕訳が aria-checked になる", () => {
    const list = { projects: [{ name: "仕事/A社", count: 2 }, { name: "仕事/B社", count: 1 }, { name: "私用", count: 3 }] };
    const html = renderToStaticMarkup(<ProjectPanel list={list} projects={["仕事/A社", ""]} toggle={() => {}} />);
    expect(html).toContain("束 仕事 を閉じる"); // 仕事 は束（子が2つ）
    // ボタンごとに分けて、中身（題）と aria-checked を見る
    const on = (label: string) => html.split("<button").find((c) => c.includes(`>${label}<`))?.includes('aria-checked="true"');
    expect(on("A社")).toBe(true);
    expect(on("B社")).toBe(false);
    expect(on("私用")).toBe(false);
    expect(on("未仕訳")).toBe(true);
  });
});

describe("メモ側（同じ基準）: タグの絞り込みの結果", () => {
  test("メモも AND / OR・束で絞れる（部品を共通にしても変わらない）", () => {
    const m = new MemoStore(new Store(":memory:").db);
    m.create({ title: "x", tags: ["旅", "宿"] } as never, "app", 1);
    m.create({ title: "y", tags: ["旅"] } as never, "app", 2);
    expect(m.list({ tags: ["旅", "宿"] }).memos.map((x) => x.title)).toEqual(["x"]);
    expect(m.list({ tags: ["旅", "宿"], tagMode: "or" }).memos.map((x) => x.title).sort()).toEqual(["x", "y"]);
  });
});
