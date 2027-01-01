import { describe, expect, test } from "bun:test";
import { beeperNetwork, channelOf, mailAccountOf } from "../src/shared/chat-ref";

describe("連絡の媒体・ネットワーク・アカウント", () => {
  test("返信先（chatRef）が先、無ければ元（source）で媒体を決める", () => {
    expect(channelOf({ source: "beeper", sourceKey: "12:34" })).toBe("beeper");
    expect(channelOf({ source: "mail", sourceKey: "personal:9" })).toBe("mail");
    // 元が app でも、あとから付けた返信先で決まる
    expect(channelOf({ source: "app", chatRef: "beeper:120" })).toBe("beeper");
    expect(channelOf({ source: "app", chatRef: "mail:lacall:5" })).toBe("mail");
    // 元が beeper でも、返信先をメールに付け替えたらメール
    expect(channelOf({ source: "beeper", sourceKey: "1:2", chatRef: "mail:personal:7" })).toBe("mail");
    expect(channelOf({ source: "app" })).toBeNull();
    expect(channelOf({ source: "ops", chatRef: "でたらめ" })).toBeNull();
  });
  test("Beeper のネットワークは、題の終わりの（…）", () => {
    expect(beeperNetwork("田中:こんにちは（Instagram）")).toBe("Instagram");
    expect(beeperNetwork("旅行/Sora:集合は9時（LINE） ")).toBe("LINE");
    expect(beeperNetwork("ネットワークなし")).toBeNull();
    expect(beeperNetwork("途中（括弧）のあとに文")).toBeNull();
    expect(beeperNetwork(undefined)).toBeNull();
  });
  test("メールのアカウントは、返信先が先、無ければ source_key の頭", () => {
    expect(mailAccountOf({ source: "mail", sourceKey: "personal:11045" })).toBe("personal");
    expect(mailAccountOf({ source: "app", chatRef: "mail:gagans:3" })).toBe("gagans");
    expect(mailAccountOf({ source: "mail", sourceKey: "personal:1", chatRef: "mail:lacall:2" })).toBe("lacall");
    expect(mailAccountOf({ source: "beeper", sourceKey: "12:34" })).toBeNull();
    expect(mailAccountOf({ source: "mail", sourceKey: null })).toBeNull();
  });
});
