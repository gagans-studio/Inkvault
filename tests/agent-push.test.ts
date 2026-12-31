import { describe, expect, test } from "bun:test";
import { AgentOps } from "../src/server/agent-ops";
import { MemoStore } from "../src/server/memos";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";

// AI が完了にした・コメントしたとき、開いている画面へすぐ知らせる（スナップショットを流す = onTasks が呼ばれる）
describe("AI の書き込みを画面へすぐ届ける", () => {
  function setup() {
    const store = new Store(":memory:");
    const tasks = new TaskStore(store.db);
    const memos = new MemoStore(store.db);
    let pushed = 0;
    const ops = new AgentOps(memos, tasks, () => void pushed++);
    return { ops, tasks, pushes: () => pushed };
  }

  test("status（完了）とコメントのどちらも知らせる", async () => {
    const { ops, tasks, pushes } = setup();
    const t = tasks.create({ title: "確認する" }, "app");
    const before = pushes();
    await ops.run("task.status", { id: String(t.id), status: "done" }, "reki");
    expect(pushes()).toBe(before + 1);
    expect(tasks.get(t.id)?.status).toBe("done");
    await ops.run("task.comment", { id: String(t.id), text: "終わりました" }, "reki");
    expect(pushes()).toBe(before + 2);
  });
});
