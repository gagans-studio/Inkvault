import { describe, expect, test } from "bun:test";
import { BeeperClient, beeperChatOf, BeeperError, type UnreadChat } from "../src/server/beeper";
import { BeeperIntake, MAX_PER_POLL, SINCE_KEY, describeChat } from "../src/server/beeper-intake";
import { AppSettings } from "../src/server/settings";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";

const T0 = Date.parse("2026-12-29T00:00:00Z");

const chat = (n: number, over: Omit<Partial<UnreadChat>, "last"> & { last?: Partial<NonNullable<UnreadChat["last"]>> | null } = {}): UnreadChat => {
  const { last, ...rest } = over;
  return {
    chat: String(n),
    title: `相手${n}`,
    network: "LINE",
    kind: "single",
    unread: 1,
    muted: false,
    archived: false,
    readOnly: false,
    lastActivity: new Date(T0 + 60_000 + n * 1000).toISOString(),
    last: last === null ? null : { id: String(n * 100), sender: `相手${n}`, mine: false, text: `こんにちは ${n}`, at: new Date(T0 + 60_000 + n * 1000).toISOString(), type: "TEXT", attachments: 0, ...last },
    ...rest,
  };
};

function setup(max?: number) {
  const store = new Store(":memory:");
  const tasks = new TaskStore(store.db, "TASK");
  const settings = new AppSettings(store.db);
  let list: UnreadChat[] = [];
  let fail: Error | null = null;
  const asked: { limit?: number; since?: Date }[] = [];
  const beeper = {
    async unread(limit?: number, since?: Date) {
      asked.push({ limit, since });
      if (fail) throw fail;
      return list;
    },
  };
  let now = T0;
  const intake = new BeeperIntake(beeper, tasks, settings, () => now, max);
  return {
    tasks,
    settings,
    intake,
    asked,
    set: (l: UnreadChat[]) => (list = l),
    failWith: (e: Error | null) => (fail = e),
    at: (ms: number) => (now = ms),
    open: () => tasks.list({ status: ["todo"], limit: 100 }).filter((t) => t.source === "beeper"),
  };
}

describe("Beeper の未読をタスクにする", () => {
  test("初回は基準の時刻を決めるだけ（積もっている未読でタスクが溢れない）", async () => {
    const s = setup();
    s.set([chat(1), chat(2)]);
    const r = await s.intake.poll();
    expect(r).toMatchObject({ created: 0, started: true });
    expect(s.open()).toHaveLength(0);
    expect(s.asked).toHaveLength(0); // Beeper にも聞かない
    expect(Number(s.settings.get(SINCE_KEY))).toBe(T0);
  });

  test("相手が最後に話した未読は、返信できるタスクになる", async () => {
    const s = setup();
    await s.intake.poll();
    s.at(T0 + 5 * 60_000);
    s.set([chat(7, { title: "R.Sasaki", last: { id: "24833", text: "<b>明日</b><br>大丈夫ですか？" } })]);
    const r = await s.intake.poll();
    expect(r).toMatchObject({ created: 1, skipped: 0, deferred: 0 });
    const [t] = s.open();
    expect(t.source).toBe("beeper");
    expect(t.sourceKey).toBe("7:24833");
    expect(t.kind).toBe("reply");
    expect(t.unread).toBe(true);
    expect(t.title).toBe("R.Sasaki:明日 大丈夫ですか？（LINE）");
    expect(t.body).toBe("明日\n大丈夫ですか？");
    expect(t.createdBy).toBe("beeper");
    // 画面の返信欄が宛先（チャット 7）を決められる形
    expect(beeperChatOf(t)).toBe("7");
    // 前回の時刻から少し重ねて聞く
    expect(s.asked[0].since?.getTime()).toBe(T0 - 2 * 60_000);
    expect(Number(s.settings.get(SINCE_KEY))).toBe(T0 + 5 * 60_000);
  });

  test("自分が最後に話したチャット・発言が無いチャットは作らない", async () => {
    const s = setup();
    await s.intake.poll();
    s.set([chat(1, { last: { mine: true } }), chat(2, { last: null }), chat(3, { unread: 0 })]);
    const r = await s.intake.poll();
    expect(r).toMatchObject({ created: 0, skipped: 3 });
    expect(s.open()).toHaveLength(0);
  });

  test("ミュートしたチャットと、人の発言でない通知（NOTICE）は作らない", async () => {
    const s = setup();
    await s.intake.poll();
    s.set([
      chat(1, { muted: true }),
      chat(2, { last: { type: "NOTICE", sender: "@sh-whatsapbot:beeper.local", text: "Successfully logged in" } }),
      chat(3, { last: { type: "STICKER", text: "", attachments: 1 } }),
    ]);
    const r = await s.intake.poll();
    expect(r).toMatchObject({ created: 1, skipped: 2 });
    expect(s.open().map((t) => t.sourceKey)).toEqual(["3:300"]);
  });

  test("返信欄が使えない形（発言の ID が数字でない）は作らない", async () => {
    const s = setup();
    await s.intake.poll();
    s.set([chat(1, { last: { id: "$abc:beeper.local" } })]);
    expect(await s.intake.poll()).toMatchObject({ created: 0, skipped: 1 });
  });

  test("同じチャットに開いたタスクがあれば、続きの発言でタスクを増やさない", async () => {
    const s = setup();
    await s.intake.poll();
    s.set([chat(5, { last: { id: "500" } })]);
    expect((await s.intake.poll()).created).toBe(1);
    s.set([chat(5, { unread: 3, last: { id: "503", text: "もう一つ" } })]);
    expect(await s.intake.poll()).toMatchObject({ created: 0, skipped: 1 });
    expect(s.open()).toHaveLength(1);
    // 見回り（エージェント）が先に作った同じチャットのタスクとも重ならない
    s.tasks.upsert({ source: "beeper", key: "9:900", title: "見回りが作った", kind: "reply" }, "mica");
    s.set([chat(9, { last: { id: "905" } })]);
    expect(await s.intake.poll()).toMatchObject({ created: 0, skipped: 1 });
    expect(s.open().filter((t) => t.sourceKey?.startsWith("9:"))).toHaveLength(1);
  });

  test("完了したあとの新しい発言は、開いたタスクが1つだけ残る", async () => {
    const s = setup();
    await s.intake.poll();
    s.at(T0 + 60_000);
    s.set([chat(5, { last: { id: "500", at: new Date(T0 + 60_000).toISOString() } })]);
    await s.intake.poll();
    const first = s.open()[0];
    s.tasks.update(first.id, { status: "done" }, "app", T0 + 120_000);
    // 完了したあと、同じ発言がまだ未読で残っていても作り直さない
    s.at(T0 + 180_000);
    expect(await s.intake.poll()).toMatchObject({ created: 0, reopened: 0 });
    expect(s.open()).toHaveLength(0);
    // 完了のあとに来た新しい発言は、また返信できるタスクになる
    s.at(T0 + 300_000);
    s.set([chat(5, { last: { id: "510", at: new Date(T0 + 290_000).toISOString(), text: "続き" } })]);
    const r = await s.intake.poll();
    expect(r.created + r.reopened).toBe(1);
    const open = s.open();
    expect(open).toHaveLength(1);
    expect(beeperChatOf(open[0])).toBe("5");
  });

  test("1回に作る数には上限があり、溢れた分は次の回に作る（時刻も進めない）", async () => {
    const s = setup(2);
    await s.intake.poll();
    s.at(T0 + 60_000);
    s.set([chat(1), chat(2), chat(3)]);
    const r = await s.intake.poll();
    expect(r).toMatchObject({ created: 2, deferred: 1 });
    // いちばん新しいチャット（3, 2）が先
    expect(s.open().map((t) => t.sourceKey).sort()).toEqual(["2:200", "3:300"]);
    expect(Number(s.settings.get(SINCE_KEY))).toBe(T0);
    s.at(T0 + 120_000);
    const r2 = await s.intake.poll();
    expect(r2).toMatchObject({ created: 1, deferred: 0 });
    expect(s.open()).toHaveLength(3);
    expect(Number(s.settings.get(SINCE_KEY))).toBe(T0 + 120_000);
    expect(MAX_PER_POLL).toBeGreaterThan(0);
  });

  test("Beeper が読めなかった回は、時刻を進めず、次の回が取り戻す", async () => {
    const s = setup();
    await s.intake.poll();
    s.failWith(new BeeperError("Beeper: 起動していない"));
    s.at(T0 + 300_000);
    const r = await s.intake.poll();
    expect(r.error).toContain("起動していない");
    expect(r.created).toBe(0);
    expect(Number(s.settings.get(SINCE_KEY))).toBe(T0);
    s.failWith(null);
    s.set([chat(4)]);
    s.at(T0 + 600_000);
    expect((await s.intake.poll()).created).toBe(1);
  });
});

describe("題と本文", () => {
  test("グループは話した人の名前を頭に、未読が複数なら件数を添える", () => {
    const d = describeChat(chat(1, { kind: "group", title: "旅行", unread: 4, last: { sender: "Sora", text: "集合は9時" } }))!;
    expect(d.title).toBe("旅行/Sora:集合は9時（LINE）");
    expect(d.body).toBe("Sora: 集合は9時\n\n（未読 4 件）");
  });

  test("文が無い発言は、種類か添付の印にする。名前の無いチャットにも題を付ける", () => {
    expect(describeChat(chat(1, { title: "", network: "", last: { text: "", type: "IMAGE", attachments: 1 } }))).toEqual({ title: "（名前なし）:（IMAGE）", body: "（IMAGE）" });
    expect(describeChat(chat(1, { last: { text: "", type: "TEXT", attachments: 2 } }))!.body).toBe("（添付）");
    expect(describeChat(chat(1, { last: null }))).toBeNull();
  });

  test("題にも発言の内容が入る（田中:そういえばだけど（LINE））。長い文は切り、改行は空白にする", () => {
    expect(describeChat(chat(1, { title: "田中", network: "LINE", last: { text: "そういえばだけど" } }))!.title).toBe("田中:そういえばだけど（LINE）");
    expect(describeChat(chat(1, { title: "田中", network: "", last: { text: "あ".repeat(40) } }))!.title).toBe(`田中:${"あ".repeat(30)}…`);
    expect(describeChat(chat(1, { title: "田中", network: "LINE", last: { text: "一行目\n\n二行目" } }))!.title).toBe("田中:一行目 二行目（LINE）");
  });

  test("長い文は切る", () => {
    expect(describeChat(chat(1, { last: { text: "あ".repeat(5000) } }))!.body.length).toBe(1000);
  });
});

describe("BeeperClient.unread", () => {
  const fake = (out: unknown) => {
    const calls: string[][] = [];
    const client = new BeeperClient(["fake"], async (args) => {
      calls.push(args);
      return { code: 0, out: JSON.stringify(out), err: "" };
    });
    return { client, calls };
  };

  test("コマンドへは「unread 件数 時刻」だけを渡す。件数は 1〜50 に収める", async () => {
    const { client, calls } = fake({ chats: [] });
    await client.unread(30, new Date("2026-12-29T01:02:03.000Z"));
    await client.unread(500);
    await client.unread(0);
    expect(calls).toEqual([["unread", "30", "2026-12-29T01:02:03.000Z"], ["unread", "50"], ["unread", "1"]]);
  });

  test("形の合わない行は捨て、足りない項目は既定値にする", async () => {
    const { client } = fake({ chats: [{ chat: "12", title: "A", last: { id: "5", mine: false, text: "hi", at: "2026-12-29T00:00:00Z", type: "TEXT" } }, { chat: "x/y" }, "bad", null, { chat: "7", last: {} }] });
    const r = await client.unread();
    expect(r.map((c) => c.chat)).toEqual(["12", "7"]);
    expect(r[0]).toMatchObject({ title: "A", unread: 0, muted: false, last: { id: "5", mine: false, attachments: 0 } });
    expect(r[1].last).toBeNull();
  });

  test("返事が壊れていたら BeeperError", async () => {
    const client = new BeeperClient(["fake"], async () => ({ code: 0, out: "not json", err: "" }));
    await expect(client.unread()).rejects.toBeInstanceOf(BeeperError);
    const bad = new BeeperClient(["fake"], async () => ({ code: 1, out: "", err: "boom" }));
    await expect(bad.unread()).rejects.toThrow("boom");
  });
});
