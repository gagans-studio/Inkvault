import { describe, expect, test } from "bun:test";
import { dueGroup, groupTasks, HOME_GROUPS } from "../src/shared/task-groups";
import { setTimeZone } from "../src/shared/time";

setTimeZone("Asia/Tokyo");
const at = (ymd: string) => new Date(`${ymd}T12:00:00+09:00`).getTime();
// 2026-12-23 は水曜（週の終わりは 12-27 の日曜、月の終わりは 12-31）
const NOW = at("2026-12-23");

describe("期日の区切り", () => {
  test("今日まで（期限切れも）・今週の日曜まで・今月中・それより先・なし", () => {
    expect(dueGroup("2026-12-01", NOW)).toBe("today");
    expect(dueGroup("2026-12-23", NOW)).toBe("today");
    expect(dueGroup("2026-12-24", NOW)).toBe("week");
    expect(dueGroup("2026-12-27", NOW)).toBe("week");
    expect(dueGroup("2026-12-28", NOW)).toBe("month");
    expect(dueGroup("2026-12-31", NOW)).toBe("month");
    expect(dueGroup("2027-01-01", NOW)).toBe("later");
    expect(dueGroup(null, NOW)).toBe("none");
  });

  test("日曜は、明日（月曜）から This week にならず今月に入る。月曜は日曜までが This week", () => {
    expect(dueGroup("2026-12-28", at("2026-12-27"))).toBe("month");
    expect(dueGroup("2026-12-27", at("2026-12-21"))).toBe("week");
    expect(dueGroup("2026-12-28", at("2026-12-21"))).toBe("month");
  });

  test("月またぎ: 月末の週は、来月の日曜までが This week、来月は Later ではなく week", () => {
    // 2026-12-30（水）→ 週の終わりは 2027-01-03
    expect(dueGroup("2027-01-03", at("2026-12-30"))).toBe("week");
    expect(dueGroup("2027-01-04", at("2026-12-30"))).toBe("later");
  });
});

describe("ホームの振り分け", () => {
  const t = (id: number, due: string | null, unread = false) => ({ id, due, unread });
  const tasks = [t(1, "2026-12-23"), t(2, "2026-12-25"), t(3, "2026-12-30"), t(4, null), t(5, "2026-12-23", true), t(6, "2026-12-24", true), t(7, null), t(8, "2027-02-01")];

  test("working → unread → 期日の順。1つのタスクは1か所だけ。空の区切りは返さない", () => {
    const g = groupTasks(tasks, { working: new Set([6]), now: NOW });
    expect(g.map((x) => [x.group, x.tasks.map((y) => y.id)])).toEqual([
      ["working", [6]],
      ["unread", [5]],
      ["today", [1]],
      ["week", [2]],
      ["month", [3]],
      ["later", [8]],
      ["none", [4, 7]],
    ]);
    expect(g.flatMap((x) => x.tasks).length).toBe(tasks.length);
  });

  test("working も unread も無ければ、その区切りは出ない。どれも無ければ空", () => {
    const g = groupTasks([t(1, "2026-12-25")], { working: new Set(), now: NOW });
    expect(g.map((x) => x.group)).toEqual(["week"]);
    expect(groupTasks([], { working: new Set() })).toEqual([]);
  });

  test("見直しは、working・unread でなければ期日の区切りの前に出る。並びの順は HOME_GROUPS", () => {
    const g = groupTasks(tasks, { working: new Set(), isReview: (x) => x.id === 7, now: NOW });
    expect(g.map((x) => x.group)).toEqual(["unread", "review", "today", "week", "month", "later", "none"]);
    expect(g.find((x) => x.group === "review")!.tasks.map((x) => x.id)).toEqual([7]);
    expect(HOME_GROUPS.indexOf("working")).toBeLessThan(HOME_GROUPS.indexOf("unread"));
    expect(HOME_GROUPS.indexOf("unread")).toBeLessThan(HOME_GROUPS.indexOf("today"));
  });

  test("元の並び（サーバーの期日順）は区切りの中で保つ", () => {
    const g = groupTasks([t(9, "2026-12-26"), t(3, "2026-12-24"), t(5, "2026-12-25")], { working: new Set(), now: NOW });
    expect(g[0].tasks.map((x) => x.id)).toEqual([9, 3, 5]);
  });
});
