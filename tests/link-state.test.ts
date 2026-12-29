import { describe, expect, test } from "bun:test";
import { LINK_SHOW_AFTER_S, linkDownShown, readLinkDown } from "../src/web/link-state";

describe("通知のつなぎの状態（APK）", () => {
  test("ブラウザ（InkvaultNative なし）・古い APK・変な値は、問題なし（0）", () => {
    expect(readLinkDown(undefined)).toBe(0);
    expect(readLinkDown({})).toBe(0);
    expect(readLinkDown({ linkDownSeconds: () => NaN })).toBe(0);
    expect(readLinkDown({ linkDownSeconds: () => -3 })).toBe(0);
    expect(readLinkDown({ linkDownSeconds: () => { throw new Error("x"); } })).toBe(0);
  });
  test("切れてからの秒数を返し、一瞬の切れ目は出さない", () => {
    expect(readLinkDown({ linkDownSeconds: () => 42.9 })).toBe(42);
    expect(linkDownShown(0)).toBe(false);
    expect(linkDownShown(LINK_SHOW_AFTER_S - 1)).toBe(false);
    expect(linkDownShown(LINK_SHOW_AFTER_S)).toBe(true);
  });
});
