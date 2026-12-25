import { describe, expect, test } from "bun:test";
import { closedHeight, HEAD, settle } from "../src/web/FolderDock";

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
