import { describe, expect, test } from "bun:test";
import { fitHeight } from "../src/web/autogrow";

describe("入力欄の高さ", () => {
  // 1行 20px、上下の余白と枠線で 18px
  test("1行ぶんなら最小の高さ。行が増えるほど伸びる", () => {
    expect(fitHeight(38, 20, 18, 1, 6)).toEqual({ height: 38, scroll: false });
    expect(fitHeight(78, 20, 18, 1, 6)).toEqual({ height: 78, scroll: false });
  });
  test("最大の行数で止まり、それを超えたら中でスクロール", () => {
    expect(fitHeight(138, 20, 18, 1, 6)).toEqual({ height: 138, scroll: false });
    expect(fitHeight(400, 20, 18, 1, 6)).toEqual({ height: 138, scroll: true });
  });
  test("最小の行数より縮まない（返信欄は2行から）", () => {
    expect(fitHeight(38, 20, 18, 2, 6)).toEqual({ height: 58, scroll: false });
  });
});
