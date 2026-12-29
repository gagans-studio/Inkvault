import { describe, expect, test } from "bun:test";
import { appFrame } from "../src/web/keyboard";

describe("キーボードが開いている間の枠", () => {
  test("開いている間だけ、見えている領域の高さとずれに合わせる（小数は丸める）", () => {
    expect(appFrame(true, { height: 412.4, offsetTop: 0 })).toEqual({ h: "412px", y: "0px" });
    // iOS: 見える領域が上へずれたとき、そのずれを返す
    expect(appFrame(true, { height: 380.6, offsetTop: 96 })).toEqual({ h: "381px", y: "96px" });
  });
  test("閉じている間は null（既定の 100dvh に任せる）", () => {
    expect(appFrame(false, { height: 800, offsetTop: 0 })).toBeNull();
  });
});
