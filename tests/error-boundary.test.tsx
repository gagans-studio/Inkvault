import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Fallback, isChunkError, shouldAutoReload } from "../src/web/ErrorBoundary";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe("ホワイトアウト対策", () => {
  test("遅延読み込みの失敗を見分ける（Chrome・Safari・Firefox の文言）", () => {
    expect(isChunkError(new TypeError("Failed to fetch dynamically imported module: https://x/assets/Habits-abc.js"))).toBe(true);
    expect(isChunkError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkError(new Error("error loading dynamically imported module"))).toBe(true);
    expect(isChunkError(new Error("Loading chunk 12 failed."))).toBe(true);
    expect(isChunkError(new Error("Cannot read properties of undefined (reading 'x')"))).toBe(false);
    expect(isChunkError(null)).toBe(false);
  });
  test("自動の読み込み直しは60秒に1回まで（無限に繰り返さない）", () => {
    const s = mem();
    expect(shouldAutoReload(s, 1_000_000)).toBe(true);
    expect(shouldAutoReload(s, 1_030_000)).toBe(false);
    expect(shouldAutoReload(s, 1_061_000)).toBe(true);
  });
  test("案内は、取得失敗とほかのエラーで文言が変わり、読み込み直すボタンがある", () => {
    const chunk = renderToStaticMarkup(<Fallback error={new TypeError("Failed to fetch dynamically imported module")} onRetry={() => {}} />);
    expect(chunk).toContain("画面の読み込みに失敗しました");
    expect(chunk).toContain("読み込み直す");
    const other = renderToStaticMarkup(<Fallback error={new Error("boom")} onRetry={() => {}} />);
    expect(other).toContain("表示でエラーが起きました");
    expect(other).toContain("boom");
  });
});
