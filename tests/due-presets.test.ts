import { describe, expect, test } from "bun:test";
import { addDays, DUE_PRESETS, dueShort, monthEnd, monthGrid, weekendOf } from "../src/shared/due-presets";

describe("期限の候補", () => {
  test("土曜（2026-12-26）: 今週末は今日、今月末は 12/31", () => {
    expect(DUE_PRESETS("2026-12-26")).toEqual([
      { label: "今日", due: "2026-12-26" },
      { label: "明日", due: "2026-12-27" },
      { label: "今週末", due: "2026-12-26" },
      { label: "今月末", due: "2026-12-31" },
    ]);
  });
  test("今週末: 月曜→土曜、金曜→土曜、日曜→その日", () => {
    expect(weekendOf("2026-12-21")).toBe("2026-12-26");
    expect(weekendOf("2026-12-25")).toBe("2026-12-26");
    expect(weekendOf("2026-12-27")).toBe("2026-12-27");
  });
  test("今月末: 2 月・うるう年・月をまたぐ", () => {
    expect(monthEnd("2027-02-10")).toBe("2027-02-28");
    expect(monthEnd("2028-02-10")).toBe("2028-02-29");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(DUE_PRESETS("2026-12-31")[3].due).toBe("2026-12-31");
  });
  test("月のカレンダーは日曜はじまりで 7 の倍数", () => {
    const g = monthGrid(2026, 12); // 12/1 は火曜
    expect(g.length % 7).toBe(0);
    expect(g.slice(0, 3)).toEqual([null, null, "2026-12-01"]);
    expect(g.filter(Boolean)).toHaveLength(31);
  });
  test("短い表記", () => {
    expect(dueShort("2026-12-26", "2026-12-26")).toBe("今日");
    expect(dueShort("2026-12-27", "2026-12-26")).toBe("明日");
    expect(dueShort("2027-01-05", "2026-12-26")).toBe("1/5");
  });
});
