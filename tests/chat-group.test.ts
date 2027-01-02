import { describe, expect, test } from "bun:test";
import { beeperChatIdOf, groupChatThreads, splitBeeperTitle } from "../src/shared/chat-group";
import type { AppTask } from "../src/shared/types";

let n = 0;
const mk = (o: Partial<AppTask>): AppTask => ({ id: ++n, title: "t", status: "todo", source: "beeper", sourceKey: null, chatRef: null, eventAt: 1, arrivedAt: 1, unread: false, needsReply: false, ...o }) as AppTask;

describe("Chat 画面の束ね（Beeper の同じチャット）", () => {
  test("題を名前・発言・ネットワークに分ける（1対1・グループ・発言なし）", () => {
    expect(splitBeeperTitle("田中:こんにちは（Instagram）")).toEqual({ name: "田中", preview: "こんにちは", network: "Instagram" });
    expect(splitBeeperTitle("旅行/Sora:集合は9時（LINE）")).toEqual({ name: "旅行", preview: "Sora: 集合は9時", network: "LINE" });
    expect(splitBeeperTitle("田中（LINE）")).toEqual({ name: "田中", preview: "", network: "LINE" });
    expect(splitBeeperTitle("田中:a:b")).toEqual({ name: "田中", preview: "a:b", network: null });
  });

  test("チャット ID は返信先が先、無ければ元。beeper でなければ null", () => {
    expect(beeperChatIdOf({ source: "beeper", sourceKey: "11:5", chatRef: null })).toBe("11");
    expect(beeperChatIdOf({ source: "app", sourceKey: null, chatRef: "beeper:12:3" })).toBe("12");
    expect(beeperChatIdOf({ source: "beeper", sourceKey: "11:5", chatRef: "beeper:13" })).toBe("13");
    expect(beeperChatIdOf({ source: "mail", sourceKey: "personal:9", chatRef: null })).toBeNull();
    expect(beeperChatIdOf({ source: "beeper", sourceKey: "abc", chatRef: null })).toBeNull();
  });

  test("同じチャットは1行に束ね、最新の発言が出る。別のチャットは別の行", () => {
    const a1 = mk({ sourceKey: "11:1", title: "田中:古い（Instagram）", eventAt: 1000, status: "done" });
    const a2 = mk({ sourceKey: "11:2", title: "田中:新しい（Instagram）", eventAt: 3000, unread: true });
    const b = mk({ sourceKey: "12:1", title: "鈴木:やあ（LINE）", eventAt: 2000 });
    const g = groupChatThreads([a1, b, a2], "beeper");
    expect(g.map((x) => x.key)).toEqual(["beeper:11", "beeper:12"]);
    expect(g[0]).toMatchObject({ name: "田中", preview: "新しい", network: "Instagram", at: 3000, openCount: 1, unread: true, done: false });
    expect(g[0].tasks.map((t) => t.id)).toEqual([a2.id, a1.id]);
    expect(g[0].open.id).toBe(a2.id);
  });

  test("返信欄は未完了の最新。全部完了なら最新の完了。印は未完了のぶんだけ見る", () => {
    const old = mk({ sourceKey: "11:1", eventAt: 1000, needsReply: true });
    const newer = mk({ sourceKey: "11:2", eventAt: 2000, status: "done", unread: true });
    const [g] = groupChatThreads([old, newer], "beeper");
    expect(g.open.id).toBe(old.id);
    expect(g).toMatchObject({ unread: false, needsReply: true, openCount: 1 });
    const [d] = groupChatThreads([mk({ sourceKey: "20:1", status: "done", eventAt: 1 }), mk({ sourceKey: "20:2", status: "done", eventAt: 2 })], "beeper");
    expect(d).toMatchObject({ done: true, openCount: 0 });
    expect(d.open.id).toBe(d.tasks[0].id);
  });

  test("読めないキー・メールは束ねない（1件ずつ）", () => {
    const x = mk({ sourceKey: "zzz", title: "a" });
    const y = mk({ sourceKey: "zzz", title: "b" });
    expect(groupChatThreads([x, y], "beeper")).toHaveLength(2);
    const m1 = mk({ source: "mail", sourceKey: "personal:1", title: "請求書" });
    const m2 = mk({ source: "mail", sourceKey: "personal:1", title: "請求書 Re" });
    expect(groupChatThreads([m1, m2], "mail").map((g) => g.name).sort()).toEqual(["請求書", "請求書 Re"]);
  });

  test("時刻が無ければ届いた時刻、同時刻は id の大きい方が新しい", () => {
    const a = mk({ sourceKey: "11:1", eventAt: null, arrivedAt: 5 });
    const b = mk({ sourceKey: "11:2", eventAt: null, arrivedAt: 5 });
    expect(groupChatThreads([a, b], "beeper")[0].tasks[0].id).toBe(b.id);
  });
});
