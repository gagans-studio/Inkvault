import { describe, expect, test } from "bun:test";
import { initialOf, mailDate, parseAddress } from "../src/web/reply-view";

describe("メールの表示の部品", () => {
  test("差出人を名前とアドレスに分ける", () => {
    expect(parseAddress("田中 太郎 <tanaka@example.com>")).toEqual({ name: "田中 太郎", addr: "tanaka@example.com" });
    expect(parseAddress('"Sora K" <s@example.com>')).toEqual({ name: "Sora K", addr: "s@example.com" });
    expect(parseAddress("a@example.com")).toEqual({ name: "", addr: "a@example.com" });
    expect(parseAddress("株式会社テスト")).toEqual({ name: "株式会社テスト", addr: "" });
  });
  test("頭文字（名前が無ければアドレス、何も無ければ ?）", () => {
    expect(initialOf("田中 太郎 <t@example.com>")).toBe("田");
    expect(initialOf("abc@example.com")).toBe("A");
    expect(initialOf("")).toBe("?");
  });
  test("日時", () => {
    expect(mailDate("2026-12-30T06:27:00Z")).toMatch(/^2026年12月30日\(水\) \d+:27$/);
    expect(mailDate("x")).toBe("");
  });
});
