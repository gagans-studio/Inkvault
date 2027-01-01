import { describe, expect, test } from "bun:test";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";

const mk = () => {
  const tasks = new TaskStore(new Store(":memory:").db);
  const add = (source: string, key: string, title: string, eventAt: number) => tasks.upsert({ source, key, title, body: "", kind: "reply", eventAt }, source).task;
  return { tasks, add };
};

describe("Chat 画面の一覧（Beeper・メール）", () => {
  test("媒体ごとに分かれ、新しい順に並ぶ。連絡でないタスクは入らない", () => {
    const { tasks, add } = mk();
    const a = add("beeper", "11:1", "田中:こんにちは（Instagram）", 1000);
    const b = add("beeper", "12:2", "旅行/Sora:集合は9時（LINE）", 3000);
    add("mail", "personal:5", "請求書の件", 2000);
    add("app", "x", "ふつうのタスク", 9000);
    const r = tasks.chatThreads({ channel: "beeper" });
    expect(r.tasks.map((t) => t.id)).toEqual([b.id, a.id]);
    expect(r.total).toBe(2);
    expect(tasks.chatThreads({ channel: "mail" }).tasks).toHaveLength(1);
  });

  test("ネットワーク・アカウントで絞れ、選び肢の件数は絞る前の数", () => {
    const { tasks, add } = mk();
    add("beeper", "11:1", "田中:a（Instagram）", 1);
    add("beeper", "12:2", "鈴木:b（Instagram）", 2);
    add("beeper", "13:3", "佐藤:c（LINE）", 3);
    const r = tasks.chatThreads({ channel: "beeper", network: "Instagram" });
    expect(r.tasks).toHaveLength(2);
    expect(r.networks).toEqual([{ name: "Instagram", count: 2 }, { name: "LINE", count: 1 }]);
    add("mail", "personal:1", "A", 1);
    add("mail", "lacall:2", "B", 2);
    add("mail", "lacall:3", "C", 3);
    const m = tasks.chatThreads({ channel: "mail", account: "lacall" });
    expect(m.tasks.map((t) => t.title)).toEqual(["C", "B"]);
    expect(m.accounts).toEqual([{ name: "lacall", count: 2 }, { name: "personal", count: 1 }]);
    expect(tasks.chatThreads({ channel: "mail", q: "a" }).tasks.map((t) => t.title)).toEqual(["A"]);
  });

  test("状態で分かれる（未完了が既定）。元が app でも、あとから返信先を付ければ入る", () => {
    const { tasks, add } = mk();
    const a = add("beeper", "11:1", "田中:a（LINE）", 1);
    add("beeper", "12:2", "鈴木:b（LINE）", 2);
    tasks.update(a.id, { status: "done" }, "app");
    expect(tasks.chatThreads({ channel: "beeper" }).tasks).toHaveLength(1);
    expect(tasks.chatThreads({ channel: "beeper", status: "done" }).tasks.map((t) => t.id)).toEqual([a.id]);
    expect(tasks.chatThreads({ channel: "beeper", status: "all" }).tasks).toHaveLength(2);
    expect(tasks.chatThreads({ channel: "beeper" }).counts).toEqual({ todo: 1, done: 1 });
    const own = tasks.create({ title: "自作", body: "" }, "app");
    tasks.update(own.id, { chatRef: "mail:personal:9" }, "app");
    expect(tasks.chatThreads({ channel: "mail" }).tasks.map((t) => t.id)).toEqual([own.id]);
    // 元が beeper でも、返信先をメールに付け替えたらメール側
    tasks.update(a.id, { status: "todo", chatRef: "mail:personal:10" }, "app");
    expect(tasks.chatThreads({ channel: "beeper" }).tasks.map((t) => t.title)).toEqual(["鈴木:b（LINE）"]);
  });

  test("上限を超えても total は全件、選び肢は全件から数える", () => {
    const { tasks, add } = mk();
    for (let i = 0; i < 7; i++) add("mail", `personal:${i}`, `M${i}`, i);
    const r = tasks.chatThreads({ channel: "mail", limit: 1 });
    expect(r.tasks).toHaveLength(1);
    expect(r.total).toBe(7);
    expect(r.accounts).toEqual([{ name: "personal", count: 7 }]);
  });
});
