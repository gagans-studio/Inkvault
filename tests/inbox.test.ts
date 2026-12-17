import { describe, expect, test } from "bun:test";
import { config } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { inboxOptions } from "../src/server/model";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";
import type { Card } from "../src/shared/types";

const mk = () => {
  const store = new Store(":memory:");
  const tasks = new TaskStore(store.db);
  const swept: Card[][] = [];
  const once: Set<string>[] = [];
  const hub = new Hub(config, store, { sweep: async (c: Card[], _now: number, o: Set<string>) => void (swept.push(c), once.push(o)) } as never);
  hub.setTasks(tasks);
  return { hub, tasks, swept, once };
};

describe("Inbox のカード", () => {
  test("作った人がカードの主。作り手が分からなければ自分", () => {
    const { hub, tasks } = mk();
    tasks.upsert({ source: "mail", key: "a", title: "期限が明日", body: "スライドを仕上げる", kind: "todo" }, "hermes/default");
    tasks.upsert({ source: "mail", key: "b", title: "app 由来", kind: "todo" }, "app");
    const by = Object.fromEntries(hub.cards().map((c) => [c.title, c]));
    expect(by["期限が明日"]).toMatchObject({ kind: "todo", agent: "default", statusLabel: "対応", body: "スライドを仕上げる" });
    expect(by["app 由来"].agent).toBe("me");
  });

  test("旧形式の見出し（gh-card）は特別扱いしない。本文のまま", () => {
    const { hub, tasks } = mk();
    tasks.upsert({ source: "mail", key: "a", title: "t", body: "gh-card: reply\nagent: acct\n---\n本文", kind: "todo" }, "hermes/default");
    expect(hub.cards()[0]).toMatchObject({ kind: "todo", body: "gh-card: reply\nagent: acct\n---\n本文" });
  });

  test("届いたときに1回だけ通知する（再通知しない）", () => {
    const { hub, tasks, swept, once } = mk();
    const { task } = tasks.upsert({ source: "mail", key: "a", title: "請求書の返信", kind: "reply" }, "hermes/default");
    hub.changed();
    expect(swept.at(-1)!.some((c) => c.appTaskId === task.id)).toBe(true);
    expect(once.at(-1)!.has(`apptask:${task.id}`)).toBe(true);
  });
});

test("選択肢は エージェントの選択肢（最大3つ）＋あとで・完了・不要。「任せる」「自分でやる」「下書き」は無い", () => {
  expect(inboxOptions(undefined).map((o) => o.id)).toEqual(["later", "ok", "dismiss"]);
  const two = inboxOptions([{ label: "A", instruction: "a" }, { label: "B", instruction: "b" }]);
  expect(two.map((o) => o.id)).toEqual(["choice-1", "choice-2", "later", "ok", "dismiss"]);
  expect(two.find((o) => o.id === "ok")).toMatchObject({ label: "完了", tone: "muted" });
  expect(two[0].tone).toBe("default");
  const four = inboxOptions(["1", "2", "3", "4"].map((x) => ({ label: x, instruction: x })));
  expect(four.filter((o) => o.id.startsWith("choice-")).length).toBe(3);
});
