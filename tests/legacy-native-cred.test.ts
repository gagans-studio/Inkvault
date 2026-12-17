import { expect, test } from "bun:test";
import { isNativeCred, prfUsable } from "../src/web/memo-prf";

test("Plasmod 時代の APK の鍵も「端末の生体認証の鍵」と判別する（パスキー扱いで atob が落ちない）", () => {
  expect(isNativeCred("plasmod-memo-abc123")).toBe(true);
  expect(isNativeCred("inkvault-memo-abc123")).toBe(true);
  expect(isNativeCred("Zm9vYmFy")).toBe(false);
  // ブラウザ（APK でない）では、APK の鍵は使えない扱いになるだけ
  expect(prfUsable("plasmod-memo-abc123")).toBe(false);
});
