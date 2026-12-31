import { afterEach, describe, expect, test } from "bun:test";
import { getTimeZone, localDay, setTimeZone, startOfDayAt, tzOffsetMs } from "../src/shared/time";

const orig = getTimeZone();
afterEach(() => setTimeZone(orig));

describe("タイムゾーン", () => {
  test("同じ時刻でも、ゾーンで日付が変わる", () => {
    const t = Date.parse("2026-11-05T20:00:00Z");
    setTimeZone("Asia/Tokyo");
    expect(localDay(t)).toBe("2026-11-06");
    expect(tzOffsetMs(t)).toBe(9 * 3600_000);
    setTimeZone("America/New_York");
    expect(localDay(t)).toBe("2026-11-05");
    expect(tzOffsetMs(t)).toBe(-5 * 3600_000);
  });

  test("夏時間も見る", () => {
    setTimeZone("America/New_York");
    expect(tzOffsetMs(Date.parse("2026-07-01T12:00:00Z"))).toBe(-4 * 3600_000);
  });

  test("不正な名前は無視する", () => {
    setTimeZone("Asia/Tokyo");
    setTimeZone("Mars/Base");
    setTimeZone(undefined);
    expect(getTimeZone()).toBe("Asia/Tokyo");
  });

  test("/api/about で画面に渡す値も、ずれは秒の端数の影響を受けない", () => {
    setTimeZone("Asia/Kolkata");
    expect(tzOffsetMs(1793980000123)).toBe(5.5 * 3600_000);
  });
});

describe("「その日」の区切り（朝 5 時）", () => {
  const jst = (s: string) => Date.parse(`${s}+09:00`);
  test("朝 5 時から次の朝 5 時までが1日。5 時前は前日に数える", () => {
    setTimeZone("Asia/Tokyo");
    expect(startOfDayAt(jst("2026-12-31T12:00:00"))).toBe(jst("2026-12-31T05:00:00"));
    expect(startOfDayAt(jst("2026-12-31T05:00:00"))).toBe(jst("2026-12-31T05:00:00"));
    expect(startOfDayAt(jst("2026-12-31T04:59:59"))).toBe(jst("2026-12-30T05:00:00"));
    expect(startOfDayAt(jst("2027-01-01T00:30:00"))).toBe(jst("2026-12-31T05:00:00"));
  });
  test("月またぎ・年またぎ・うるう日・ほかのゾーン", () => {
    setTimeZone("Asia/Tokyo");
    expect(startOfDayAt(jst("2027-01-01T03:00:00"))).toBe(jst("2026-12-31T05:00:00"));
    expect(startOfDayAt(jst("2028-03-01T02:00:00"))).toBe(jst("2028-02-29T05:00:00"));
    setTimeZone("America/New_York");
    expect(startOfDayAt(Date.parse("2026-07-01T08:00:00Z"))).toBe(Date.parse("2026-06-30T09:00:00Z")); // 現地 4 時（夏時間 -4）→ 前日の 5 時 = 前日 09:00Z
  });
});
