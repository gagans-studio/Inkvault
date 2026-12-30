import { describe, expect, test } from "bun:test";
import { MailError, MailClient, type UnreadMail } from "../src/server/mail";
import { MailIntake, MAX_PER_POLL, describeMail, sinceKey } from "../src/server/mail-intake";
import { AppSettings } from "../src/server/settings";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";

const T0 = Date.parse("2026-12-29T00:00:00Z");
const mail = (n: number, over: Partial<UnreadMail> = {}): UnreadMail => ({
  account: "personal",
  id: String(n),
  subject: `件名${n}`,
  from: `a${n}@example.jp`,
  fromName: `相手${n}`,
  date: new Date(T0 + 60_000 + n * 1000).toISOString(),
  flags: [],
  ...over,
});

function setup(accounts = ["personal"], max?: number) {
  const store = new Store(":memory:");
  const tasks = new TaskStore(store.db, "TASK");
  const settings = new AppSettings(store.db);
  const lists: Record<string, UnreadMail[]> = {};
  const fail: Record<string, Error> = {};
  const asked: { account: string; since?: Date }[] = [];
  const client = {
    async unread(account: string, _limit?: number, since?: Date) {
      asked.push({ account, since });
      if (fail[account]) throw fail[account];
      return lists[account] ?? [];
    },
  };
  let now = T0;
  const intake = new MailIntake(client, accounts, tasks, settings, () => now, max);
  return { tasks, settings, intake, asked, lists, fail, at: (ms: number) => (now = ms) };
}

describe("メールの取り込み", () => {
  test("初回は基準の時刻を決めるだけ。積もっている未読ではタスクを作らない", async () => {
    const s = setup();
    s.lists.personal = [mail(1)];
    const r = await s.intake.poll();
    expect(r.started).toEqual(["personal"]);
    expect(r.created).toBe(0);
    expect(s.settings.get(sinceKey("personal"))).toBe(String(T0));
    expect(s.asked).toEqual([]);
  });

  test("2回目から、未読をタスクにする（source=mail、キー <アカウント>:<番号>、種類 reply）。返信欄が使える形", async () => {
    const s = setup();
    await s.intake.poll();
    s.at(T0 + 300_000);
    s.lists.personal = [mail(1), mail(2)];
    const r = await s.intake.poll();
    expect(r.created).toBe(2);
    const t = s.tasks.bySource("mail", "personal:2")!;
    expect(t.title).toBe("件名2（相手2）");
    expect(t.kind).toBe("reply");
    expect(t.body).toContain("a2@example.jp");
    expect(s.asked[0].since?.getTime()).toBe(T0 - 120_000);
    expect(s.settings.get(sinceKey("personal"))).toBe(String(T0 + 300_000));
  });

  test("同じメールは二重にしない。終わったタスクも開き直さない（未読のまま残るため）", async () => {
    const s = setup();
    await s.intake.poll();
    s.at(T0 + 300_000);
    s.lists.personal = [mail(1)];
    await s.intake.poll();
    const t = s.tasks.bySource("mail", "personal:1")!;
    s.tasks.setStatusBy(t.id, "done", "", "owner");
    s.at(T0 + 600_000);
    const r = await s.intake.poll();
    expect(r.created).toBe(0);
    expect(r.skipped).toBe(1);
    expect(s.tasks.bySource("mail", "personal:1")!.status).toBe("done");
  });

  test("既読・ID の形が合わないものは作らない。chat カードに付け済みのものも作らない", async () => {
    const s = setup();
    await s.intake.poll();
    s.at(T0 + 300_000);
    const other = s.tasks.upsert({ source: "app", key: "x", title: "別のタスク", body: "" }, "a").task;
    s.tasks.update(other.id, { chatRef: "mail:personal:7" }, "owner");
    s.lists.personal = [mail(3, { flags: ["Seen"] }), mail(4, { id: "abc" }), mail(7)];
    const r = await s.intake.poll();
    expect(r.created).toBe(0);
    expect(r.skipped).toBe(3);
  });

  test("アカウントごとに独立: 1つが読めなくても他は進み、読めなかった方の時刻は進まない", async () => {
    const s = setup(["personal", "work"]);
    await s.intake.poll();
    s.at(T0 + 300_000);
    s.fail.work = new MailError("接続できない");
    s.lists.personal = [mail(1)];
    const r = await s.intake.poll();
    expect(r.created).toBe(1);
    expect(r.errors).toEqual(["work: 接続できない"]);
    expect(s.settings.get(sinceKey("work"))).toBe(String(T0));
    expect(s.settings.get(sinceKey("personal"))).toBe(String(T0 + 300_000));
  });

  test("1回の上限を超えたら次の回へ回し、時刻は進めない", async () => {
    const s = setup(["personal"], 2);
    await s.intake.poll();
    s.at(T0 + 300_000);
    s.lists.personal = [mail(1), mail(2), mail(3)];
    const r = await s.intake.poll();
    expect(r.created).toBe(2);
    expect(r.deferred).toBe(1);
    expect(s.tasks.bySource("mail", "personal:1")).toBeNull();
    expect(s.settings.get(sinceKey("personal"))).toBe(String(T0));
    expect(MAX_PER_POLL).toBe(20);
  });

  test("題と本文: 差出人名が無ければメールアドレス、件名が無ければ（件名なし）", () => {
    expect(describeMail(mail(1, { fromName: "", subject: "" })).title).toBe("（件名なし）（a1@example.jp）");
  });
});

describe("MailClient.unread", () => {
  test("コマンドへ unread アカウント 件数 時刻 を渡し、番号が数字でないものは捨てる", async () => {
    const calls: string[][] = [];
    const c = new MailClient(["x"], async (args) => {
      calls.push(args);
      return { code: 0, err: "", out: JSON.stringify({ mails: [{ id: "5", subject: "s", from: "a@b.jp", fromName: "A", date: "d", flags: ["seen"] }, { id: "../x" }] }) };
    });
    const r = await c.unread("personal", 10, new Date("2026-12-29T00:00:00.000Z"));
    expect(calls[0]).toEqual(["unread", "personal", "10", "2026-12-29T00:00:00Z"]);
    expect(r).toEqual([{ account: "personal", id: "5", subject: "s", from: "a@b.jp", fromName: "A", date: "d", flags: ["seen"] }]);
  });
});
