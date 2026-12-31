import { describe, expect, test } from "bun:test";
import { autoOpenHeight, closedHeight, HEAD, restoreHeights, settle, tapTarget, topHeight } from "../src/web/FolderDock";

const closed = [closedHeight(0, 3), closedHeight(1, 3), closedHeight(2, 3)];

describe("重なったカードの高さ", () => {
  test("畳んだ高さは、奥ほど見出し1枚ぶん高い", () => {
    expect(closed).toEqual([3 * HEAD, 2 * HEAD, HEAD]);
  });
  test("手前（log）を高くすると、奥の meta・chat も一緒に上がる。奥より高いカードはできない", () => {
    const h = settle(closed, 2, 400, 700);
    expect(h[2]).toBe(400);
    expect(h[1]).toBe(400 + HEAD);
    expect(h[0]).toBe(400 + 2 * HEAD);
  });
  test("奥（chat）だけを開いても、手前は動かない", () => {
    expect(settle(closed, 0, 500, 700)).toEqual([500, 2 * HEAD, HEAD]);
  });
  test("奥（chat）を低くすると、手前の高いカードも一緒に下がる", () => {
    const open = settle(closed, 2, 400, 700);
    const h = settle(open, 0, 200, 700);
    expect(h[0]).toBe(200);
    expect(h[1]).toBe(200 - HEAD);
    expect(h[2]).toBe(200 - 2 * HEAD);
  });
  test("畳んだ高さより低くはならず、最大も超えない", () => {
    expect(settle(closed, 1, 0, 700)[1]).toBe(2 * HEAD);
    const h = settle(closed, 2, 99999, 700);
    expect(h[0]).toBe(700);
    expect(h[2]).toBe(700 - 2 * HEAD);
    for (let i = 0; i < 2; i++) expect(h[i]).toBeGreaterThanOrEqual(h[i + 1] + HEAD);
  });
});

describe("連絡からできたタスクの chat を自動で開く", () => {
  test("開く高さはタップで開くときと同じ。ほかより手前の重なりも守る", () => {
    const ids = ["agent", "chat", "meta"];
    const mins = ids.map((_, i) => closedHeight(i, 3));
    const h = settle(restoreHeights(null, ids, 700), 1, autoOpenHeight(700, 1, 0.8, mins[1]), 700);
    expect(h[1]).toBe(Math.round(700 * 0.8) - HEAD);
    expect(h[0]).toBeGreaterThanOrEqual(h[1] + HEAD);
    expect(h[2]).toBe(mins[2]);
    // 小さい画面でも、見出しの上に最低限の高さは出す
    expect(autoOpenHeight(200, 1, 0.8, mins[1])).toBe(mins[1] + 160);
  });
});

describe("見出しのタップ", () => {
  test("一番上でなければ一番上まで伸ばし、一番上なら一番下（畳む）まで下げる。手前のカードの重なりも守る", () => {
    const closed = [0, 1, 2].map((i) => closedHeight(i, 3));
    for (const i of [0, 1, 2]) {
      expect(tapTarget(closed[i], i, 3, 700)).toBe(topHeight(i, 700));
      expect(tapTarget(300 - i * HEAD, i, 3, 700)).toBe(topHeight(i, 700));
      expect(tapTarget(topHeight(i, 700), i, 3, 700)).toBe(closed[i]);
    }
    const up = settle(closed, 1, tapTarget(closed[1], 1, 3, 700), 700);
    expect(up[1]).toBe(700 - HEAD);
    expect(up[0]).toBeGreaterThanOrEqual(up[1] + HEAD);
    expect(up[2]).toBe(closed[2]);
    const down = settle(up, 1, tapTarget(up[1], 1, 3, 700), 700);
    expect(down[1]).toBe(closed[1]);
  });
});
