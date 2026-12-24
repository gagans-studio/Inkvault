import { describe, expect, test } from "bun:test";
import { createApp } from "../src/server/app";
import { config } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";
import type { NavBadges, Report } from "../src/shared/types";

describe("レポートと下のメニューの数字", () => {
  function setup() {
    const store = new Store(":memory:");
    const tasks = new TaskStore(store.db);
    const hub = new Hub(config, store, null);
    hub.setTasks(tasks);
    tasks.upsert({ source: "mail", key: "k", title: "請求書", kind: "reply" }, "hermes/default");
    return createApp({ ...config, devNoAuth: true }, hub, store, ".", { tasks });
  }

  test("タスクの枚が先頭、自分のタスク、Inbox の順（エージェントの実績は無い）", async () => {
    const r = (await (await setup().request("/api/report")).json()) as Report;
    expect(r.slides.map((s) => s.kind)).toEqual(["tasks", "mine", "waiting"]);
  });

  test("数字: ホーム＝Inbox のカード", async () => {
    const n = (await (await setup().request("/api/badges")).json()) as NavBadges;
    expect(n.home).toBe(1);
    expect(n).toEqual({ home: 1, watch: 0 });
  });
});
