import { describe, expect, test } from "bun:test";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";
import { groupTasks } from "../src/shared/task-groups";

const fresh = () => new TaskStore(new Store(":memory:").db);
const mail = (over: Record<string, unknown> = {}) => ({ source: "mail", key: "personal:1", title: "田中さんから", body: "返信", kind: "reply", ...over });

describe("返事待ち（Unreply）", () => {
  test("メール・Beeper から来たタスクは返事待ち。開いて既読にしても残る", () => {
    const s = fresh();
    const { task } = s.upsert(mail(), "mail", 1000);
    expect(task).toMatchObject({ unread: true, needsReply: true, replyMuted: false });
    expect(s.markRead(task.id)).toMatchObject({ unread: false, needsReply: true });
  });

  test("自分で作ったタスクは返事待ちにならない", () => {
    const s = fresh();
    const { task } = s.upsert({ source: "app", key: "x", title: "買い物", body: "", kind: "todo" }, "app", 1000);
    expect(task.needsReply).toBe(false);
  });

  test("エージェントのコメントで返事待ちになる。自分のコメントでは付かない", () => {
    const s = fresh();
    const { task } = s.upsert({ source: "app", key: "x", title: "調べもの", body: "", kind: "todo" }, "app", 1000);
    s.comment(task.id, "メモ", "app");
    expect(s.get(task.id)).toMatchObject({ needsReply: false });
    s.comment(task.id, "調べました", "reki");
    expect(s.get(task.id)).toMatchObject({ unread: true, needsReply: true });
  });

  test("返したら消える。完了にしても消える", () => {
    const s = fresh();
    const a = s.upsert(mail(), "mail", 1000).task;
    expect(s.markReplied(a.id).needsReply).toBe(false);
    const b = s.upsert(mail({ key: "personal:2", title: "別の件" }), "mail", 1000).task;
    expect(b.needsReply).toBe(true);
    expect(s.update(b.id, { status: "done" }, "app").needsReply).toBe(false);
    const c = s.upsert(mail({ key: "personal:3", title: "さらに別の件" }), "mail", 1000).task;
    expect(s.decide(c.id, "done", "", "app", 2000).needsReply).toBe(false);
  });

  test("ほかの編集（期日など）では消えない", () => {
    const s = fresh();
    const a = s.upsert(mail(), "mail", 1000).task;
    expect(s.update(a.id, { due: "2027-01-10" }, "app")).toMatchObject({ needsReply: true, unread: false });
  });

  test("ミュート: 印が消え、新しい連絡でも付かない（未読にはなる）。解除すると、また付く", () => {
    const s = fresh();
    const a = s.upsert(mail(), "mail", 1000).task;
    expect(s.setReplyMuted(a.id, true)).toMatchObject({ replyMuted: true, needsReply: false });
    s.markRead(a.id);
    s.comment(a.id, "届きました", "reki");
    expect(s.get(a.id)).toMatchObject({ unread: true, needsReply: false, replyMuted: true });
    expect(s.setReplyMuted(a.id, false)).toMatchObject({ replyMuted: false, needsReply: false });
    s.comment(a.id, "もう一度", "reki");
    expect(s.get(a.id)).toMatchObject({ needsReply: true });
  });

  test("完了したものが、元の新しい動きで戻ったら返事待ち。ミュート中は付かない", () => {
    const s = fresh();
    const a = s.upsert(mail(), "mail", 1000).task;
    s.decide(a.id, "done", "", "app", 2000);
    expect(s.upsert(mail({ eventAt: 5000 }), "mail", 6000).task).toMatchObject({ status: "todo", needsReply: true });
    const b = s.upsert(mail({ key: "personal:9", title: "ミュートの件" }), "mail", 1000).task;
    s.setReplyMuted(b.id, true);
    s.decide(b.id, "done", "", "app", 2000);
    expect(s.upsert(mail({ key: "personal:9", title: "ミュートの件", eventAt: 5000 }), "mail", 6000).task).toMatchObject({ status: "todo", unread: true, needsReply: false });
  });
});

describe("ホームの区切り", () => {
  const t = (id: number, over: Record<string, unknown> = {}) => ({ id, due: null as string | null, unread: false, needsReply: false, ...over });
  test("working → unread → unreply → 期日。unread のほうが先。期日なしでも上に出る", () => {
    const g = groupTasks([t(1), t(2, { needsReply: true }), t(3, { unread: true, needsReply: true }), t(4, { needsReply: true, due: "2027-03-01" })], { working: new Set(), now: new Date("2026-12-31T12:00:00+09:00").getTime() });
    expect(g.map((x) => [x.group, x.tasks.map((y) => y.id)])).toEqual([["unread", [3]], ["unreply", [2, 4]], ["none", [1]]]);
  });
});
