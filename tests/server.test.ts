import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createApp } from "../src/server/app";
import { requireLogin, requireRootLogin, tailscaleEnv } from "../src/server/auth";
import { config } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { deriveCards, snoozeUntil } from "../src/server/model";
import { cardNotice, Notifier } from "../src/server/notify";
import { NotifyFeed } from "../src/server/notify-feed";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";
import { hoursLabel, staleHours } from "../src/shared/types";

const cfg = config;
const NOW = 1_800_000_000_000;
const NONE = { snoozedUntil: new Map<string, number>(), decidedAt: new Map<string, number>() };
const mail = (over: Record<string, unknown> = {}) => ({ source: "mail", key: "thread-1", title: "田中商事 請求書", body: "返信の要否", kind: "reply", ...over });

/** Inbox のタスクが2件ある状態 */
function setup() {
  const store = new Store(":memory:");
  const tasks = new TaskStore(store.db);
  const hub = new Hub(cfg, store, null);
  hub.setTasks(tasks);
  const a = tasks.upsert(mail({ key: "a", title: "請求書の返信", choices: [{ label: "来週払いで返信", instruction: "来週払いで返信して" }] }), "hermes/default", NOW - 3600_000).task;
  const b = tasks.upsert(mail({ key: "b", title: "日程の確認", kind: "confirm" }), "hermes/acct", NOW - 1000).task;
  return { store, tasks, hub, a, b, keyA: `apptask:${a.id}`, keyB: `apptask:${b.id}` };
}

describe("model", () => {
  test("Inbox のタスクがカードになる。選択肢はエージェントが付けたもの＋あとで・完了・不要", () => {
    const { tasks, a, b } = setup();
    const cards = deriveCards(cfg.profiles, NONE, tasks.inbox(), Date.now());
    expect(cards.map((c) => c.appTaskId).sort()).toEqual([a.id, b.id].sort());
    const ca = cards.find((c) => c.appTaskId === a.id)!;
    expect(ca.options.map((o) => o.id)).toEqual(["choice-1", "later", "ok", "dismiss"]);
    expect(ca).toMatchObject({ kind: "reply", statusLabel: "返信", title: "請求書の返信" });
    expect(cards.find((c) => c.appTaskId === b.id)!.options.map((o) => o.id)).toEqual(["later", "ok", "dismiss"]);
  });

  test("同じ種類では長く待っているカードが古い順に先に来て、新しいものは新しい順", () => {
    const tasks = new TaskStore(new Store(":memory:").db);
    const mk = (k: string, hoursAgo: number) => tasks.upsert(mail({ key: k, title: k }), "hermes/default", NOW - hoursAgo * 3600_000).task;
    for (const [k, h] of [["new", 1], ["old8", 8], ["mid", 2], ["old5", 5]] as const) mk(k, h);
    const cards = deriveCards(cfg.profiles, NONE, tasks.inbox(), NOW);
    expect(cards.map((c) => c.title)).toEqual(["old8", "old5", "new", "mid"]);
    expect(staleHours(cards[0], NOW)).toBe(8);
    expect(staleHours(cards[2], NOW)).toBeNull();
    expect([4, 23, 24, 47, 72, 29 * 24 + 23, 30 * 24, 65 * 24].map((h) => hoursLabel(h).short)).toEqual(["4h", "23h", "1d", "1d", "3d", "29d", "1m", "2m"]);
    expect(hoursLabel(48).long).toBe("2日");
  });

  test("スヌーズ中と判断済みのカードは隠れ、カードが更新されたら再び出る。伏せたものは別に取れて期限が付く", () => {
    const { tasks, a, b } = setup();
    const inbox = tasks.inbox();
    const now = Date.now();
    const ka = `apptask:${a.id}`, kb = `apptask:${b.id}`;
    const base = { snoozedUntil: new Map([[ka, now + 60_000]]), decidedAt: new Map([[kb, Number.MAX_SAFE_INTEGER]]) };
    expect(deriveCards(cfg.profiles, base, inbox, now)).toEqual([]);
    const later = { ...base, decidedAt: new Map([[kb, 0]]) };
    expect(deriveCards(cfg.profiles, later, inbox, now).map((c) => c.key)).toEqual([kb]);
    expect(deriveCards(cfg.profiles, { ...base, snoozed: "only" }, inbox, now).map((c) => [c.key, c.snoozedUntil])).toEqual([[ka, now + 60_000]]);
    // 期限が過ぎたら普通のカードに戻る
    expect(deriveCards(cfg.profiles, { ...base, snoozed: "only" }, inbox, now + 120_000)).toEqual([]);
  });
});

describe("判断の実行", () => {
  test("完了: タスクが Done になり、カードが消える。書いたコメントは決定として残る", () => {
    const { hub, tasks, store, a, keyA } = setup();
    hub.act(keyA, "ok", "見た", "app");
    expect(tasks.get(a.id)!.status).toBe("done");
    expect(hub.cards().some((c) => c.key === keyA)).toBe(false);
    expect(store.decidedAt().has(keyA)).toBe(true);
  });

  test("不要: Done（不要）。元に新しい動きがあれば Inbox に戻る", () => {
    const { hub, tasks, a, keyA } = setup();
    hub.act(keyA, "dismiss", "要らない", "app");
    expect(tasks.get(a.id)).toMatchObject({ status: "done", doneReason: "unneeded" });
    expect(tasks.upsert(mail({ key: "a", eventAt: NOW + 5000 }), "hermes/default", NOW + 6000)).toMatchObject({ action: "reopened" });
  });

  test("エージェントが付けた選択肢: 選んだ内容を記録して Todo にする", () => {
    const { hub, tasks, a, keyA } = setup();
    hub.act(keyA, "choice-1", "急ぎで", "app");
    expect(tasks.get(a.id)!.status).toBe("todo");
    expect(tasks.events(a.id).map((e) => JSON.stringify(e)).join("\n")).toContain("来週払いで返信");
  });

  test("「あとで」は伏せるだけ。伏せたカードはスナップショットの snoozed に残り、そこから判断もできる。コメントは捨てない", () => {
    const { hub, tasks, a, keyA } = setup();
    hub.act(keyA, "later", "明日見る", "app");
    expect(tasks.get(a.id)!.status).toBe("inbox");
    expect(hub.cards().some((c) => c.key === keyA)).toBe(false);
    expect(hub.snapshot().snoozed.map((c) => c.key)).toEqual([keyA]);
    expect(tasks.events(a.id).map((e) => JSON.stringify(e)).join("\n")).toContain("明日見る");
    hub.act(keyA, "ok", "", "app");
    expect(tasks.get(a.id)!.status).toBe("done");
  });

  test("コメントだけ書く（判断はしない）", () => {
    const { hub, tasks, a, keyA } = setup();
    hub.commentCard(keyA, "メモ書き");
    expect(tasks.get(a.id)!.status).toBe("inbox");
    expect(hub.cards().some((c) => c.key === keyA)).toBe(true);
    expect(tasks.events(a.id).map((e) => JSON.stringify(e)).join("\n")).toContain("メモ書き");
  });

  test("無いカード・無い選択肢は断る", () => {
    const { hub, keyA, keyB } = setup();
    expect(() => hub.act("apptask:99999", "ok", "", "app")).toThrow("判断済み");
    expect(() => hub.act(keyA, "allow", "", "app")).toThrow("選択肢");
    expect(() => hub.act(keyB, "choice-1", "", "app")).toThrow("選択肢");
  });

  test("あとでの長さを指定すると、その時刻まで伏せる", () => {
    const { hub, store, keyA } = setup();
    hub.act(keyA, "later", "", "app", "week");
    expect(store.snoozedUntil().get(keyA)).toBe(snoozeUntil("week"));
  });
});

describe("通知", () => {
  /** 流れに出た通知を集める */
  function notifier(store: Store, over: Partial<typeof cfg> = {}) {
    const feed = new NotifyFeed(store.db);
    const notices = () => feed.since(0).filter((e) => e.type === "notice");
    return { n: new Notifier({ ...cfg, ...over }, store, feed), notices };
  }

  test("カードの通知: 押すとカードを開く", () => {
    const { hub, keyA } = setup();
    const m = cardNotice(cfg, hub.cards().find((c) => c.key === keyA)!, 1);
    expect(m.path).toBe(`#/card/${encodeURIComponent(keyA)}`);
  });

  test("初回 → 再通知（間隔後）→ 回数を超えたら止まる", async () => {
    const { hub, store, keyA } = setup();
    const { n, notices } = notifier(store, { renotifyMin: 15, renotifyMax: 2 });
    const cards = hub.cards().filter((c) => c.key === keyA);
    const t0 = Date.now();
    await n.sweep(cards, t0);
    expect(notices().length).toBe(1);
    await n.sweep(cards, t0 + 5 * 60_000); // まだ間隔内
    expect(notices().length).toBe(1);
    await n.sweep(cards, t0 + 16 * 60_000);
    expect(notices().length).toBe(2);
    expect(store.notification(keyA)!.attempts).toBe(2);
    await n.sweep(cards, t0 + 32 * 60_000); // 回数上限
    await n.sweep(cards, t0 + 60 * 60_000);
    expect(notices().length).toBe(2);
  });

  test("既読にしたら再通知しない・カードが消えたら記録も消える", async () => {
    const { hub, store, keyA } = setup();
    const { n, notices } = notifier(store);
    const cards = hub.cards();
    await n.sweep(cards);
    store.markSeen(keyA);
    await n.sweep(cards, Date.now() + 60 * 60_000);
    expect(notices().length).toBe(cards.length + cards.length - 1);
    await n.sweep([]);
    expect(store.notification(keyA)).toBeNull();
  });
});

describe("あとで", () => {
  test("あとでの長さ: 3時間・次の朝 8 時（JST）・次の月曜の朝", () => {
    // 2026-11-05 は木曜。22:00 JST
    const now = Date.UTC(2026, 10, 5, 13, 0);
    expect(snoozeUntil("3h", now)).toBe(now + 3 * 3_600_000);
    expect(new Date(snoozeUntil("morning", now)).toISOString()).toBe("2026-11-05T23:00:00.000Z"); // 11/06 08:00 JST
    expect(new Date(snoozeUntil("week", now)).toISOString()).toBe("2026-11-08T23:00:00.000Z"); // 11/09（月）08:00 JST
    // 朝 8 時より前なら、今日の 8 時
    const early = Date.UTC(2026, 10, 5, 21, 0); // 11/06 06:00 JST
    expect(new Date(snoozeUntil("morning", early)).toISOString()).toBe("2026-11-05T23:00:00.000Z");
    // 月曜の朝なら、来週の月曜
    const monday = Date.UTC(2026, 10, 9, 0, 0); // 11/09（月）09:00 JST
    expect(new Date(snoozeUntil("week", monday)).toISOString()).toBe("2026-11-15T23:00:00.000Z");
  });

});

describe("検索・レポート", () => {
  test("Inbox・判断を日本語で引ける。番号そのものなら、そのタスクが一番上", () => {
    const { hub, a } = setup();
    hub.snapshot();
    hub.act(`apptask:${a.id}`, "ok", "staging を見てからマージ", "app");
    expect(hub.find("マージ").map((h) => h.kind)).toContain("decision");
    expect(hub.find("存在しない言葉")).toEqual([]);
    expect(hub.find("100%_")).toEqual([]); // LIKE の記号を素通ししない
    const t = a.ref ? a : null;
    if (t) expect(hub.find(t.ref!.toLowerCase())[0]).toMatchObject({ kind: "apptask", ref: String(t.id) });
    expect(hub.find("TASK-99999")).toEqual([]);
  });

  test("レポートは、タスク・自分のタスク・Inbox の順。開くと日付ごとに1件、検索に残る", async () => {
    const store = new Store(":memory:");
    const tasks = new TaskStore(store.db);
    const hub = new Hub(cfg, store, null);
    hub.setTasks(tasks);
    tasks.upsert(mail(), "hermes/default");
    const app = createApp({ ...cfg, devNoAuth: true }, hub, store, ".", { tasks });
    const r = (await (await app.request("/api/report")).json()) as { slides: { kind: string }[] };
    expect(r.slides.map((s) => s.kind)).toEqual(["tasks", "mine", "waiting"]);
    await app.request("/api/report");
    expect(hub.find("レポート").filter((h) => h.kind === "report").length).toBe(1);
  });
});

describe("認証（入口は Tailscale だけ）", () => {
  const base = { allowedLogins: ["owner@example.com"], devNoAuth: false, tailscaleSelfIps: ["100.64.0.1", "fd7a:115c:a1e0::1"] };
  const me = { "Tailscale-User-Login": "owner@example.com" };
  const phone = { "X-Forwarded-For": "100.64.0.9" };

  function appWith(c: typeof base | Omit<typeof base, "tailscaleSelfIps">) {
    const app = new Hono();
    app.use("*", requireLogin(c));
    app.get("/api/snapshot", (x) => x.text("ok"));
    app.get("/api/health", (x) => x.text("ok"));
    app.post("/notify-relay", (x) => x.text("ok"));
    return (headers: Record<string, string>, env?: object) => app.request("/api/snapshot", { headers }, env);
  }

  test("Tailscale の入口（unix ソケット）から来た、許可リストの本人だけ通す", async () => {
    const get = appWith(base);
    expect((await get({ ...phone, ...me }, tailscaleEnv())).status).toBe(200);
    expect((await get({ ...phone, "Tailscale-User-Login": "other@example.com" }, tailscaleEnv())).status).toBe(403);
    expect((await get(phone, tailscaleEnv())).status).toBe(403);
  });

  test("TCP（127.0.0.1）は VPS の中の誰でも叩けるので、ヘッダーを付けても通さない", async () => {
    const get = appWith(base);
    expect((await get({ ...phone, ...me })).status).toBe(403);
    // 印に似せた env（文字列のキー）でも通らない
    expect((await get({ ...phone, ...me }, { "via-tailscale": true })).status).toBe(403);
  });

  test("VPS 自身から tailnet 越しに来たもの（開発くんなど）は、本人の名前が付いていても通さない", async () => {
    const get = appWith(base);
    expect((await get({ ...me, "X-Forwarded-For": "100.64.0.1" }, tailscaleEnv())).status).toBe(403);
    expect((await get({ ...me, "X-Forwarded-For": "FD7A:115C:A1E0::1" }, tailscaleEnv())).status).toBe(403);
    // どこから来たか分からないものも通さない
    expect((await get(me, tailscaleEnv())).status).toBe(403);
    // VPS の住所が分からない（tailscale ip が読めなかった）ときは全部断る
    const { tailscaleSelfIps: _, ...noSelf } = base;
    expect((await appWith(noSelf)({ ...phone, ...me }, tailscaleEnv())).status).toBe(403);
    expect((await appWith({ ...base, tailscaleSelfIps: ["*"] })({ ...phone, ...me }, tailscaleEnv())).status).toBe(403);
  });

  test("Cloudflare Access の JWT はもう本人の証明にならない", async () => {
    expect((await appWith(base)({ "cf-ray": "abc", "Cf-Access-Jwt-Assertion": "x.y.z" })).status).toBe(403);
  });

  test("死活確認と知らせの受け口は認証の手前を通す（受け口の中でトークンを照らす）", async () => {
    const app = new Hono();
    app.use("*", requireLogin(base));
    app.get("/api/health", (x) => x.text("ok"));
    app.post("/notify-relay", (x) => x.text("ok"));
    app.post("/api/act/:t/:o", (x) => x.text("ok"));
    expect((await app.request("/api/health")).status).toBe(200);
    expect((await app.request("/notify-relay", { method: "POST" })).status).toBe(200);
    // 前の通知ボタンの道は、もう認証なしでは通らない
    expect((await app.request("/api/act/x/y", { method: "POST" })).status).toBe(403);
  });

  test("root 作業の承認: Tailscale の入口から来た VPS の外の本人だけ。VPS 自身・TCP のヘッダーは通さない", async () => {
    const app = new Hono();
    app.use("*", requireRootLogin(base));
    app.post("/api/root/approve", (c) => c.text(String(c.get("loginName" as never))));
    const post = (headers: Record<string, string>, env?: object) => app.request("/api/root/approve", { method: "POST", headers: { ...me, ...headers } }, env);
    const ok = await post(phone, tailscaleEnv());
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("owner@example.com（Tailscale）");
    expect((await post({ "X-Forwarded-For": "100.64.0.1" }, tailscaleEnv())).status).toBe(403); // VPS 自身（開発くん）
    expect((await post({}, tailscaleEnv())).status).toBe(403); // 接続元なし
    expect((await post({ ...phone, "Tailscale-User-Login": "other@example.com" }, tailscaleEnv())).status).toBe(403);
    expect((await post(phone)).status).toBe(403); // TCP
  });
});

describe("初回の案内", () => {
  test("呼び名が既定のままなら案内を出し、終えたら出さない。呼び名を決めてある環境は出さない", async () => {
    const { createApp } = await import("../src/server/app");
    const { Store } = await import("../src/server/store");
    const { config } = await import("../src/server/config");
    const make = (ownerName: string) => {
      const app = createApp({ ...config, devNoAuth: true, ownerName }, {} as never, new Store(":memory:"), ".", {});
      return async () => ((await (await app.request("/api/about")).json()) as { setupDone: boolean }).setupDone;
    };
    expect(await make("とある人")()).toBe(true);
    const fresh = createApp({ ...config, devNoAuth: true, ownerName: "オーナー" }, {} as never, new Store(":memory:"), ".", {});
    const done = async () => ((await (await fresh.request("/api/about")).json()) as { setupDone: boolean }).setupDone;
    expect(await done()).toBe(false);
    expect((await (await fresh.request("/api/setup")).json()) as { agents: unknown[] }).toMatchObject({ done: false });
    expect((await fresh.request("/api/setup/done", { method: "POST" })).status).toBe(200);
    expect(await done()).toBe(true);
  });
});

describe("持ち主のカード", () => {
  test("肩書きと色を保存し、使い始めの日は1度だけ決まる。不正な色は断る", async () => {
    const { createApp } = await import("../src/server/app");
    const { Store } = await import("../src/server/store");
    const { config } = await import("../src/server/config");
    const { Hub } = await import("../src/server/hub");
    const st = new Store(":memory:");
    const cfg = { ...config, devNoAuth: true };
    const app = createApp(cfg, new Hub(cfg, st, null), st, ".", {});
    const about = async () => (await (await app.request("/api/about")).json()) as { ownerTitle: string; ownerColor?: string; joinedAt: number };
    const patch = (b: unknown) => app.request("/api/about", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
    const first = await about();
    expect(first.joinedAt).toBeGreaterThan(0);
    expect((await patch({ title: "  指揮官 ", color: "#112233" })).status).toBe(200);
    const next = await about();
    expect(next).toMatchObject({ ownerTitle: "指揮官", ownerColor: "#112233", joinedAt: first.joinedAt });
    expect((await patch({ color: "red" })).status).toBe(400);
    expect((await patch({ owner: "  " })).status).toBe(400);
    const fd = new FormData();
    fd.append("file", new File(["not image"], "a.png"));
    expect((await app.request("/api/about/avatar", { method: "POST", body: fd })).status).toBe(400);
    // カードの画像の受け渡しは PNG だけ。受け取ったら保存用の名前で返す
    expect((await app.request("/api/about/card-image", { method: "POST", body: "not png" })).status).toBe(400);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
    const up = (await (await app.request("/api/about/card-image", { method: "POST", body: png })).json()) as { id: string };
    const got = await app.request(`/api/about/card-image/${up.id}`);
    expect(got.status).toBe(200);
    expect(got.headers.get("Content-Disposition")).toContain("inkvault-card.png");
    expect((await app.request("/api/about/card-image/none")).status).toBe(404);
  });
});
