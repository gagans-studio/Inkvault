import { describe, expect, test } from "bun:test";
import { createApp } from "../src/server/app";
import { config } from "../src/server/config";
import { approvalNotice, cardNotice, Notifier, replyNotice, runNotice } from "../src/server/notify";
import { NotifyFeed } from "../src/server/notify-feed";
import { Store } from "../src/server/store";
import type { Card, NoticeEvent } from "../src/shared/types";

const card = (key: string): Card =>
  ({
    key,
    kind: "blocked",
    agent: "dev",
    title: "PR をマージしていいか",
    body: "テストは通った",
    statusLabel: "止まった",
    createdAt: 1,
    options: [
      { id: "approve", label: "進めて", tone: "primary" },
      { id: "revise", label: "指示して進めて", tone: "default", needsText: true },
      { id: "mine", label: "自分でやる", tone: "default" },
      { id: "later", label: "あとで", tone: "quiet" },
      { id: "dismiss", label: "不要", tone: "quiet" },
    ],
  }) as Card;

describe("APK の通知（TASK-250）", () => {
  test("カードの通知: ボタンはその場で返す選択肢だけ・行き先は（カードの key が apptask: でなければ）一覧", () => {
    const n = cardNotice(config, card("task:k1"), 1);
    expect(n).toMatchObject({ kind: "card", key: "task:k1", priority: 4, path: "#/" });
    expect(n.actions).toEqual([{ label: "進めて", option: "approve" }]);
    expect(cardNotice(config, card("task:k1"), 2).title).toStartWith("【再通知】");
  });

  test("Notifier: 流れに出し、無くなったカードは clear", async () => {
    const store = new Store(":memory:");
    const feed = new NotifyFeed(store.db);
    const seen: NoticeEvent[] = [];
    feed.subscribe((e) => seen.push(e));
    const n = new Notifier(config, store, feed);
    await n.sweep([card("task:k1")]);
    await n.sweep([card("task:k1")]); // 2回目は再通知の時刻前なので出ない
    await n.sweep([]);
    expect(seen.map((e) => [e.type, e.type === "clear" ? e.key : e.kind])).toEqual([
      ["notice", "card"],
      ["clear", "task:k1"],
    ]);
    expect(feed.since(0).map((e) => e.id)).toEqual(seen.map((e) => e.id));
    expect(feed.since(seen[0].id).map((e) => e.type)).toEqual(["clear"]);
    expect(feed.last()).toBe(seen[1].id);
  });

  test("/api/notify/stream: since より後の分を送り、そのあとの新しいものも流す", async () => {
    const store = new Store(":memory:");
    const feed = new NotifyFeed(store.db);
    const a = feed.add(cardNotice(config, card("task:a"), 1));
    feed.add(cardNotice(config, card("task:b"), 1));
    const hub = { snapshot: () => ({}), subscribe: () => () => {} };
    const app = createApp({ ...config, devNoAuth: true }, hub as never, store, "/nonexistent", { feed });
    const res = await app.request(`/api/notify/stream?since=${a.id}`);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    let text = "";
    const until = async (re: RegExp) => {
      while (!re.test(text)) text += new TextDecoder().decode((await reader.read()).value);
    };
    await until(/task:b/);
    expect(text).toContain("event: hello");
    expect(text).not.toContain("task:a"); // since の分は送らない
    feed.clear("task:b");
    await until(/event: clear/);
    expect(text).toContain("event: clear");
    await reader.cancel();
  });
});

describe("ウィジェット（TASK-249）", () => {
  test("/api/widget: Inbox の枚数と一番上の1枚（行き先つき）。無ければ top は null", async () => {
    const store = new Store(":memory:");
    let cards: Card[] = [card("task:k1"), card("perm:t:r")];
    const hub = { snapshot: () => ({}), subscribe: () => () => {}, cards: () => cards };
    const app = createApp({ ...config, devNoAuth: true }, hub as never, store, "/nonexistent");
    const a = await (await app.request("/api/widget")).json();
    expect(a).toMatchObject({ count: 2, top: { key: "task:k1", title: "PR をマージしていいか", label: "止まった", agent: "dev", path: "#/" } });
    cards = [];
    expect(await (await app.request("/api/widget")).json()).toMatchObject({ count: 0, top: null });
  });
});

describe("通知の一新（4種類・タスク単位）", () => {
  const t = { id: 7, title: "請求書を確認する" };

  test("返事: 1タスク＝1本（key は apptask:<番号>）。本文は返事の頭、押すとタスクの詳細", () => {
    const n = replyNotice(config, t, "dev", "確認しました。\n\n  金額は合っています。");
    expect(n).toMatchObject({ topic: "reply", key: "apptask:7", path: "#/todo/7", priority: 4 });
    expect(n.message).toBe("確認しました。 金額は合っています。");
    expect(n.title).toContain("請求書を確認する");
    expect(replyNotice(config, t, "dev", "").message).toBe("返事が届きました");
    expect(replyNotice(config, t, "dev", "あ".repeat(900)).message.length).toBeLessThanOrEqual(401);
  });

  test("実行中: 音なし（priority 1）・key は run:<番号>（返事の通知と別）", () => {
    expect(runNotice(config, t, "dev")).toMatchObject({ topic: "run", key: "run:7", priority: 1, kind: "system", path: "#/todo/7" });
  });

  test("承認待ち: 最優先（5）・key は approve:<依頼 ID>・本文に何の許可か", () => {
    const n = approvalNotice(config, t, "dev", "req-1", "rm -rf build");
    expect(n).toMatchObject({ topic: "approval", key: "approve:req-1", priority: 5, path: "#/todo/7" });
    expect(n.message).toContain("rm -rf build");
  });

  test("メール・SNS の新着: 見出しは「メール · 件名」、本文は届いた文、ボタンは「返信」", () => {
    const mail = { ...card("apptask:9"), source: "mail", title: "請求書の件", body: "ご確認ください" } as Card;
    const n = cardNotice(config, mail, 1);
    expect(n).toMatchObject({ topic: "message", key: "apptask:9", path: "#/todo/9", title: "メール · 請求書の件", message: "ご確認ください" });
    expect(n.actions).toEqual([{ label: "返信", path: "#/todo/9" }]);
    expect(cardNotice(config, { ...mail, source: "beeper" } as Card, 1).title).toStartWith("Beeper · ");
  });

  test("返事の通知が出たばかりのタスクは、汎用の未読通知で上書きしない。時間が経てば出す", async () => {
    const store = new Store(":memory:");
    const feed = new NotifyFeed(store.db);
    const n = new Notifier(config, store, feed);
    const now = Date.now();
    feed.add(replyNotice(config, t, "dev", "確認しました"), now);
    await n.sweep([card("apptask:7")], now + 1000);
    expect(feed.since(0).filter((e) => e.type === "notice")).toHaveLength(1);
    expect(feed.latest("apptask:7")).toMatchObject({ type: "notice", topic: "reply" });

    const store2 = new Store(":memory:");
    const feed2 = new NotifyFeed(store2.db);
    feed2.add(replyNotice(config, t, "dev", "確認しました"), now);
    await new Notifier(config, store2, feed2).sweep([card("apptask:7")], now + 5 * 60_000);
    expect(feed2.since(0).filter((e) => e.type === "notice")).toHaveLength(2);
  });

  test("latest: 消されたら clear が最新。無ければ null", () => {
    const feed = new NotifyFeed(new Store(":memory:").db);
    expect(feed.latest("run:7")).toBeNull();
    feed.add(runNotice(config, t, "dev"));
    feed.clear("run:7");
    expect(feed.latest("run:7")?.type).toBe("clear");
  });
});
