import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "../src/server/config";
import { Hub } from "../src/server/hub";
import { MemoStore } from "../src/server/memos";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";

const fresh = () => new TaskStore(new Store(":memory:").db);
const mail = (over: Record<string, unknown> = {}) => ({ source: "mail", key: "thread-1", title: "田中商事 請求書", body: "返信の要否", kind: "reply", ...over });

describe("タスクの登録（同じ元は1件）", () => {
  test("初回は 未読、同じ元は1件のまま、中身が変われば更新", () => {
    const s = fresh();
    const a = s.upsert(mail(), "hermes/default", 1000);
    expect(a).toMatchObject({ action: "created", task: { status: "todo", unread: true, kind: "reply", sourceKey: "thread-1", createdBy: "hermes/default" } });
    expect(s.upsert(mail(), "hermes/default", 2000).action).toBe("unchanged");
    expect(s.upsert(mail({ body: "期限が明日" }), "hermes/default", 3000)).toMatchObject({ action: "updated", task: { body: "期限が明日", status: "todo", unread: true } });
    expect(s.list().length).toBe(1);
  });

  test("完了は、同じ元に新しい動きが無ければ起こさない。新しい動きがあれば 未読 に戻す（2026-10-29 から）", () => {
    const s = fresh();
    const { task } = s.upsert(mail(), "hermes/default", 1000);
    s.decide(task.id, "done", "", "app", 2000, "");
    expect(s.upsert(mail(), "hermes/default", 3000)).toMatchObject({ action: "ignored", task: { status: "done" } });
    expect(s.unread()).toEqual([]);
    expect(s.upsert(mail({ eventAt: 5000 }), "hermes/default", 6000)).toMatchObject({ action: "reopened", task: { status: "todo", unread: true } });
  });

  test("ops はキーが回ごとに揺れても同じ件にまとめる（本番で不要にしたものが再浮上していた）", () => {
    const s = fresh();
    const ops = (key: string, over: Record<string, unknown> = {}) => ({ source: "ops", key, title: "ICANN 連絡先確認", kind: "confirm", ...over });
    const a = s.upsert(ops("domain:example-voters.com:icann-verification"), "hermes/ops", 1000).task;
    const b = s.upsert(ops("supabase:oauth-app-approval", { title: "Supabase の OAuth アプリ許可" }), "hermes/ops", 1000).task;
    const c = s.upsert(ops("aws:bedrock-claude-sonnet-46-subscription", { title: "Bedrock の Marketplace 購読" }), "hermes/ops", 1000).task;
    for (const t of [a, b, c]) s.decide(t.id, "done", "", "app", 2000);
    // 次の回: 言い方が変わっただけ・新しい動きなし → 出さない
    for (const k of ["domain:example-voters.com:icann-verify", "domain:example-voters.com", "supabase:oauth-approval", "aws:bedrock-subscription"])
      expect(s.upsert(ops(k, { title: "言い方違い" }), "hermes/default", 3000)).toMatchObject({ action: "ignored" });
    expect(s.unread()).toEqual([]);
    // 新しい動きがあれば戻る
    expect(s.upsert(ops("domain:example-voters.com", { eventAt: 4000 }), "hermes/default", 4000)).toMatchObject({ action: "reopened", task: { id: a.id } });
    // 別の件はまとめない
    for (const k of ["domain:example-infos.org", "supabase:app1:rls-grants", "vps:disk-usage", "aws:bedrock"])
      expect(s.upsert(ops(k, { title: k }), "hermes/default", 5000).action).toBe("created");
    // メール・Beeper のキーは揺れの扱いをしない（題名が違えば別の件）
    s.upsert(mail({ key: "a:x-y-z" }), "hermes/default", 6000);
    expect(s.upsert(mail({ key: "a:x-y", title: "山田工業 見積の確認" }), "hermes/default", 6000).action).toBe("created");
  });

  test("Beeper は、チャットが違えば題名が近くても別の件（A（Instagram）と B（Instagram））", () => {
    const s = fresh();
    const up = (key: string, title: string, at: number) => s.upsert({ source: "beeper", key, title, kind: "reply" }, "beeper", at);
    const a = up("1455:24904", "田中（Instagram）", 1000);
    const b = up("414:24927", "小林（Instagram）", 2000);
    expect(b.action).toBe("created");
    expect(b.task.id).not.toBe(a.task.id);
    expect(s.get(a.task.id)).toMatchObject({ title: "田中（Instagram）", sourceKey: "1455:24904" });
    // 同じチャットの続きは、これまでどおり同じ件
    expect(up("1455:24904", "田中（Instagram）", 3000).action).toBe("unchanged");
  });

  test("キーが違っても題名がほぼ同じなら同じ件（本番の LIFF SDK・ドメイン・田中さん）", () => {
    const s = fresh();
    const up = (source: string, key: string, title: string, at: number, eventAt?: number) => s.upsert({ source, key, title, kind: "confirm", eventAt }, "hermes/default", at);
    const sdk = up("mail", "1921", "LINE LIFF SDK v2.31.1 更新（11/24 の外部ブラウザ制限前）", 1000).task;
    // 催促メール（別のメッセージ番号）と ops の言い換えは、どちらも同じ件
    expect(up("mail", "1924", "acme: LIFF SDK を v2.31.1 以降へ更新（11/24 に旧版の利用制限）", 2000)).toMatchObject({ action: "updated", task: { id: sdk.id } });
    expect(up("ops", "line:liff-sdk-update", "LINE：LIFF SDK を v2.31.1 以降へ更新（11/24 に旧版の利用制限）", 3000).task.id).toBe(sdk.id);
    expect(s.events(sdk.id).filter((e) => e.text.startsWith("同じ件が別の元")).length).toBe(2);
    const dom = up("ops", "domain:example-infos.org", "example-infos.org の有効期限が 11/01（自動更新オフ）", 1000).task;
    expect(up("mail", "acme:1920", "example-infos.org のドメイン期限（11/01・自動更新OFF）", 2000).task.id).toBe(dom.id);
    const bp = up("beeper", "!a:beeper.local:6546", "田中さん ログイン通知の確認・YouTube公開URLの反映報告", 1000).task;
    expect(up("beeper", "79:6562", "田中さん：YouTube外部公開URLの反映報告（①②の回答）", 2000).task.id).toBe(bp.id);
    // 本番で別件だった組はまとめない
    for (const [a, b] of [
      ["#全体連絡 本番の滞在期間の回答（回答必須）", "サークルA：本番の滞在期間アンケートの回答・役者継続の意向"],
      ["Google Chat 4-1_開発全体: 佐藤さんの返答（demo app 録音）", "鈴木さん demo app 提案書への経営層向けFBへの返信"],
      ["段3: MCP の OAuth ログインをアプリから中継", "段4: 秘密をアプリから直接入れる口"],
    ]) {
      const x = up("beeper", `x:${a}`, a, 5000).task;
      expect(up("beeper", `y:${b}`, b, 5000).task.id).not.toBe(x.id);
    }
    // 30 日より前のものとは比べない
    expect(up("mail", "9999", "LINE LIFF SDK v2.31.1 更新（11/24 の外部ブラウザ制限前）", 1000 + 31 * 86_400_000).action).toBe("created");
  });

  test("不要の廃止: 古い dismissed は Done になり、理由の列とトリガーは消える。普通の done はそのまま", () => {
    const store = new Store(":memory:");
    const s = new TaskStore(store.db);
    const mk = (key: string) => s.upsert({ source: "mail", key, title: key, eventAt: 900 }, "hermes/default", 1000).task;
    const [old, plain] = [mk("old"), mk("plain")];
    s.decide(plain.id, "done", "", "app", 2000, "確認した");
    store.db.query("UPDATE tasks SET status = 'dismissed' WHERE id = ?").run(old.id);
    // 廃止前の DB: 理由の列とトリガーがある
    store.db.exec("ALTER TABLE tasks ADD COLUMN done_reason TEXT");
    store.db.exec("CREATE TRIGGER tasks_done_reason AFTER UPDATE OF status ON tasks WHEN NEW.status != 'done' AND NEW.done_reason IS NOT NULL BEGIN UPDATE tasks SET done_reason = NULL WHERE id = NEW.id; END");
    store.db.exec("UPDATE tasks SET done_reason = 'unneeded' WHERE id = " + old.id);
    const after = new TaskStore(store.db);
    expect(after.get(old.id)).toMatchObject({ status: "done" });
    expect(after.get(plain.id)).toMatchObject({ status: "done" });
    expect((store.db.query("PRAGMA table_info(tasks)").all() as { name: string }[]).some((c) => c.name === "done_reason")).toBe(false);
    expect(store.db.query("SELECT 1 FROM sqlite_master WHERE name = 'tasks_done_reason'").get()).toBeNull();
    // 古い dismissed の指定は Done として受ける
    expect(after.list({ status: ["dismissed"] }).map((t) => t.id).sort()).toEqual([old.id, plain.id].sort());
    expect(after.setStatusBy(mk("x").id, "dismissed", "", "tsumugi", 3000)).toMatchObject({ status: "done" });
  });

  test("完了にしても理由は付かない。戻すと Todo", () => {
    const s = fresh();
    const t = s.create({ title: "x" }, "app");
    expect(s.update(t.id, { status: "done" }, "app", 3000)).toMatchObject({ status: "done" });
    expect(s.update(t.id, { status: "todo" }, "app", 6000)).toMatchObject({ status: "todo" });
    expect("doneReason" in (s.get(t.id) as object)).toBe(false);
  });

  test("完了にした件も、同じキーに新しい動きがあれば 未読 に戻る", () => {
    const s = fresh();
    const t = s.upsert(mail({ eventAt: 900 }), "hermes/default", 1000).task;
    s.decide(t.id, "done", "", "app", 2000, "");
    expect(s.upsert(mail({ eventAt: 3000 }), "hermes/default", 3000)).toMatchObject({ action: "reopened", task: { status: "todo", unread: true } });
  });

  test("Done の一覧は既定で承認の記録を外す。未完了の承認依頼は残り、件数も合う", () => {
    const store = new Store(":memory:");
    const s = new TaskStore(store.db);
    s.upsert({ source: "mail", key: "m", title: "メール" }, "hermes/default", 1000);
    const done = s.upsert({ source: "mail", key: "n", title: "済みメール" }, "hermes/default", 1000).task;
    s.decide(done.id, "done", "", "app", 2000);
    const mk = (key: string, status: string) => store.db.query("INSERT INTO tasks (title, body, kind, status, source, source_key, created_by, arrived_at, created_at, updated_at) VALUES (?, '', 'confirm', ?, 'perm', ?, 'dev', 1, 1, 1)").run(key, status, key);
    mk("p1", "done");
    mk("p2", "todo");
    const hidden = s.view({ status: ["done"], hideDoneApprovals: true });
    expect(hidden.tasks.map((t) => t.title)).toEqual(["済みメール"]);
    expect(hidden.counts).toMatchObject({ todo: 2, done: 1 });
    expect(s.view({ status: ["done"] }).tasks.length).toBe(2);
  });

  test("済みは、判断より後に元の動きがあったときだけ 未読 に戻す", () => {
    const s = fresh();
    const { task } = s.upsert(mail({ eventAt: 500 }), "hermes/default", 1000);
    s.decide(task.id, "done", "確認", "app", 2000);
    expect(s.upsert(mail({ eventAt: 1500 }), "hermes/default", 3000).action).toBe("ignored"); // 判断より前の動き
    expect(s.upsert(mail(), "hermes/default", 3000).action).toBe("ignored"); // 動きの時刻なし
    const r = s.upsert(mail({ eventAt: 2500, body: "先方から返信が来た" }), "hermes/default", 4000);
    expect(r).toMatchObject({ action: "reopened", task: { status: "todo", unread: true, body: "先方から返信が来た" } });
    expect(r.task.arrivedAt).toBeGreaterThan(2000);
    expect(s.events(task.id).map((e) => e.kind)).toEqual(["reopen", "decide", "create"]);
  });

  test("完了は、新しい動き（返事が来た）で 未読 に戻る。自分でやる（todo）は戻さない", () => {
    const s = fresh();
    const a = s.upsert(mail(), "x", 1000).task;
    s.decide(a.id, "done", "", "app", 2000);
    expect(s.upsert(mail({ eventAt: 3000 }), "x", 3000).action).toBe("reopened");
    const b = s.upsert(mail({ key: "thread-2", title: "山田工業 見積" }), "x", 1000).task;
    s.decide(b.id, "todo", "", "app", 2000);
    expect(s.upsert(mail({ key: "thread-2", title: "山田工業 見積", eventAt: 3000 }), "x", 3000)).toMatchObject({ action: "updated", task: { status: "todo" } });
  });

  test("入力の確かめ: key・title が要る、due は日付、source は英小文字", () => {
    const s = fresh();
    expect(() => s.upsert(mail({ key: " " }), "x")).toThrow(/key/);
    expect(() => s.upsert(mail({ title: "" }), "x")).toThrow(/title/);
    expect(() => s.upsert(mail({ due: "明日" }), "x")).toThrow(/due/);
    expect(() => s.upsert(mail({ source: "メール" }), "x")).toThrow(/source/);
  });

});

describe("タスクからカード", () => {
  function setup() {
    const store = new Store(":memory:");
    const tasks = new TaskStore(store.db);
    const hub = new Hub(config, store, null);
    hub.setTasks(tasks);
    return { hub, tasks };
  }

  test("未読 のタスクがカードになり、「不要」（完了・不要）で消えて、同じ元は新しい動きがあったときだけ戻る", () => {
    const { hub, tasks } = setup();
    tasks.upsert(mail({ agent: "acct" }), "hermes/default");
    const card = hub.cards().find((c) => c.key.startsWith("apptask:"))!;
    expect(card).toMatchObject({ kind: "reply", source: "mail", agent: "default" });
    expect(card.ref).toBeUndefined(); // メールのスレッド ID は見せない
    expect(card.options.map((o) => o.id)).toEqual(["later", "ok"]);
    hub.act(card.key, "ok", "営業メール", "app");
    expect(hub.cards().some((c) => c.key === card.key)).toBe(false);
    expect(tasks.list({ status: ["done"] }).length).toBe(1);
    tasks.upsert(mail(), "hermes/default"); // 同じ元・新しい動きなし → 出ない
    expect(hub.cards().some((c) => c.key.startsWith("apptask:"))).toBe(false);
    tasks.upsert(mail({ eventAt: Date.now() + 1000 }), "hermes/default"); // 先方から新しい返信 → また出る
    expect(hub.cards().some((c) => c.key.startsWith("apptask:"))).toBe(true);
  });

  test("エージェントが付けた選択肢（最大3つ）がボタンになり、押すとその内容が記録されて Todo になる", () => {
    const { hub, tasks } = setup();
    const { task } = tasks.upsert(
      mail({
        key: "choice-1",
        title: "請求書に返信するか？",
        choices: [
          { label: "下書きを頼む", instruction: "返信の下書きを作る（送信しない）" },
          { label: "金額の確認を頼む", instruction: "台帳と照合して報告する" },
          "経理に回す",
          { label: "4つ目は切れる", instruction: "x" },
          { label: "下書きを頼む", instruction: "重複は捨てる" },
        ],
      }),
      "hermes/default",
    );
    expect(tasks.get(task.id)!.choices!.map((c) => c.label)).toEqual(["下書きを頼む", "金額の確認を頼む", "経理に回す"]);
    expect(tasks.get(task.id)!.choices![2]).toEqual({ label: "経理に回す", instruction: "経理に回す" });
    const card = hub.cards().find((c) => c.key === `apptask:${task.id}`)!;
    expect(card.options.map((o) => o.id)).toEqual(["choice-1", "choice-2", "choice-3", "later", "ok"]);
    hub.act(card.key, "choice-2", "急ぎで", "app");
    expect(tasks.get(task.id)!.status).toBe("todo");
    expect(tasks.events(task.id).some((e) => e.text.includes("急ぎで"))).toBe(true);
    // 付けずに来た更新では、選択肢を消さない
    tasks.upsert(mail({ key: "choice-1", title: "請求書に返信するか？（更新）" }), "hermes/default");
    expect(tasks.get(task.id)!.choices).toHaveLength(3);
  });

  test("カードに「任せる」は無い", () => {
    const { hub, tasks } = setup();
    const { task } = tasks.upsert({ source: "beeper", key: "chat-9:msg-3", title: "打ち合わせの日程", kind: "todo" }, "hermes/default");
    const card = hub.cards().find((c) => c.key === `apptask:${task.id}`)!;
    expect(card.options.map((o) => o.id)).toEqual(["later", "ok"]);
    expect(() => hub.act(card.key, "handle", "来週で", "app")).toThrow("選択肢");
    expect(tasks.get(task.id)!.unread).toBe(true);
  });

  test("「完了」は done に、「あとで」は伏せるだけ（タスクは 未読 のまま）", () => {
    const { hub, tasks } = setup();
    const a = tasks.upsert(mail({ key: "a" }), "x").task;
    const b = tasks.upsert(mail({ key: "b", title: "山田工業 見積" }), "x").task;
    hub.act(`apptask:${a.id}`, "ok", "", "app");
    hub.act(`apptask:${b.id}`, "later", "週明けに", "app");
    expect(tasks.get(a.id)!.status).toBe("done");
    expect(tasks.get(b.id)!.unread).toBe(true);
    expect(hub.cards("only").some((c) => c.key === `apptask:${b.id}`)).toBe(true);
    expect(tasks.events(b.id)[0]).toMatchObject({ kind: "comment", text: "週明けに" });
  });
});

describe("タスクの画面（段階2）", () => {
  test("画面で足す・書き換える・状態を変える・記録が残る", () => {
    const s = fresh();
    const t = s.create({ title: "見積もりを送る", project: "probe", due: "2026-10-30" }, "app", 1000);
    expect(t).toMatchObject({ status: "todo", source: "app", sourceKey: null, project: "probe", due: "2026-10-30" });
    const u = s.update(t.id, { body: "先方は木曜まで", due: null, baseUpdatedAt: t.updatedAt }, "app", 2000);
    expect(u).toMatchObject({ body: "先方は木曜まで", due: null });
    expect(() => s.update(t.id, { title: "x", baseUpdatedAt: t.updatedAt }, "app", 3000)).toThrow(/ほかで書き換え/);
    expect(s.update(t.id, { status: "done" }, "app", 4000)).toMatchObject({ status: "done", decidedAt: 4000 });
    expect(s.events(t.id).map((e) => [e.kind, e.text])).toEqual([
      ["decide", "Done"],
      ["update", "本文・期日 → なし"],
      ["create", "画面で追加"],
    ]);
    expect(() => s.create({ title: " " }, "app")).toThrow(/題/);
    expect(() => s.update(t.id, { due: "来週" }, "app")).toThrow(/期日/);
  });

  test("一覧: 期日の近い順、状態ごとの件数、プロジェクトで絞る", () => {
    const s = fresh();
    s.create({ title: "b", due: "2026-11-02", project: "P" }, "app");
    s.create({ title: "a", due: "2026-10-31" }, "app");
    s.create({ title: "c" }, "app");
    s.upsert(mail(), "hermes/default");
    const v = s.view({});
    expect(v.tasks.map((t) => t.title)).toEqual(["a", "b", "田中商事 請求書", "c"]); // 期日の無いものは新しい順
    expect(v.counts).toMatchObject({ todo: 4, done: 0 });
    expect(v.projects).toEqual([{ name: "P", count: 1 }]);
    expect(s.view({ project: "P" }).tasks.map((t) => t.title)).toEqual(["b"]);
    expect(s.view({ project: "" }).tasks.length).toBe(3);
    expect(s.unread().map((t) => t.source)).toEqual(["mail"]);
  });

  test("アプリ全体の検索に載り、完了にしても残る", () => {
    const store = new Store(":memory:");
    const s = new TaskStore(store.db);
    const { SearchIndex } = require("../src/server/search") as typeof import("../src/server/search");
    const idx = new SearchIndex(store.db);
    const t = s.create({ title: "サーバーの更新", body: "カーネルを上げる" }, "app");
    expect(idx.search("カーネル").map((h) => [h.kind, h.ref])).toEqual([["apptask", String(t.id)]]);
    s.update(t.id, { status: "done" }, "app");
    expect(idx.search("カーネル").length).toBe(1);
  });

  test("API: 一覧・作成・更新・コメント（カンバンの /api/tasks とは別）", async () => {
    const { createApp } = await import("../src/server/app");
    const store = new Store(":memory:");
    const tasks = new TaskStore(store.db);
    const hub = new Hub({ ...config, devNoAuth: true }, store, null);
    hub.setTasks(tasks);
    const app = createApp({ ...config, devNoAuth: true }, hub, store, ".", { tasks });
    const call = (method: string, path: string, body?: unknown) =>
      app.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const made = await (await call("POST", "/api/apptasks", { title: "書類を出す", due: "2026-11-01" })).json();
    expect(made).toMatchObject({ title: "書類を出す", status: "todo" });
    expect((await call("PATCH", `/api/apptasks/${made.id}`, { status: "done", baseUpdatedAt: made.updatedAt })).status).toBe(200);
    expect((await call("PATCH", `/api/apptasks/${made.id}`, { title: "x", baseUpdatedAt: made.updatedAt })).status).toBe(409);
    expect((await (await call("GET", "/api/apptasks")).json()).tasks).toEqual([]);
    expect((await (await call("GET", "/api/apptasks?status=done")).json()).tasks.length).toBe(1);
    const c = await (await call("POST", `/api/apptasks/${made.id}/comment`, { text: "提出済み" })).json();
    expect(c.events[0]).toMatchObject({ kind: "comment", text: "提出済み", author: "app" });
    expect((await call("GET", "/api/apptasks/abc")).status).toBe(400);
    expect((await call("GET", "/api/apptasks/999")).status).toBe(404);
    const snap = (await call("GET", "/api/apptasks/1")).headers.get("cache-control");
    expect(snap).toBe("no-store");
  });
});

describe("状態は4つ（2026-10-29）", () => {
  test("前の返事待ちは、起動のときに完了へ移し、記録に残す", () => {
    const { Database } = require("bun:sqlite") as typeof import("bun:sqlite");
    const db = new Database(":memory:");
    const a = new TaskStore(db);
    const t = a.upsert({ source: "mail", key: "w1", title: "返事待ちだったもの" }, "x", 1000).task;
    db.query("UPDATE tasks SET status = 'waiting' WHERE id = ?").run(t.id);
    const b = new TaskStore(db);
    expect(b.get(t.id)?.status).toBe("done");
    expect(b.events(t.id)[0].text).toBe("返事待ちから完了へ（状態を4つにしたため）");
    // 新しい動きがあれば、これまでの返事待ちと同じく 未読 に戻る
    expect(b.upsert({ source: "mail", key: "w1", title: "返事待ちだったもの", eventAt: Date.now() + 1000 }, "x").action).toBe("reopened");
  });
});

describe("Inbox をやめて未読にした（2026-12-26）", () => {
  const DAY = 86_400_000;

  test("起動のとき、Inbox・AI-Driven のものは Todo にして既読にする。期日なしには見直しの日が付く。列名も直る", () => {
    const { Database } = require("bun:sqlite") as typeof import("bun:sqlite");
    const db = new Database(":memory:");
    const a = new TaskStore(db);
    const x = a.upsert(mail({ key: "k1" }), "x", 1000).task;
    const y = a.create({ title: "任せ中だったもの", due: "2026-12-30" }, "app", 1000);
    const z = a.create({ title: "期日なし" }, "app", 1000);
    db.exec("ALTER TABLE tasks RENAME COLUMN arrived_at TO inbox_at");
    db.exec("ALTER TABLE tasks DROP COLUMN unread");
    db.exec("ALTER TABLE tasks DROP COLUMN review_at");
    db.exec("ALTER TABLE tasks DROP COLUMN slept");
    db.query("UPDATE tasks SET status = 'inbox' WHERE id = ?").run(x.id);
    db.query("UPDATE tasks SET status = 'doing' WHERE id = ?").run(y.id);
    const b = new TaskStore(db);
    expect(b.get(x.id)).toMatchObject({ status: "todo", unread: false });
    expect(b.get(y.id)).toMatchObject({ status: "todo", unread: false, reviewAt: null });
    expect(b.get(z.id)!.reviewAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(b.unread()).toEqual([]);
    expect(b.get(x.id)!.arrivedAt).toBe(x.arrivedAt);
  });

  test("見回りが入れたものは未読の Todo。開く（markRead）と既読。画面で足したものは最初から既読", () => {
    const s = fresh();
    const t = s.upsert(mail(), "hermes/default", 1000).task;
    expect(t).toMatchObject({ status: "todo", unread: true });
    expect(s.create({ title: "自分で足した" }, "app", 1000)).toMatchObject({ unread: false });
    expect(s.unread().map((x) => x.id)).toEqual([t.id]);
    const r = s.markRead(t.id);
    expect(r.unread).toBe(false);
    expect(r.updatedAt).toBe(t.updatedAt); // 開いただけでは更新時刻を動かさない
    expect(s.unread()).toEqual([]);
  });

  test("AI のコメント・新しい返事は、既読の Todo を未読に戻す。自分（app）のコメント・Done・開いて既読は変えない", () => {
    const s = fresh();
    const t = s.create({ title: "見積" }, "app", 1000);
    expect(t.unread).toBe(false);
    expect(s.comment(t.id, "自分のメモ", "app", 2000).unread).toBe(false);
    const c = s.comment(t.id, "確認しました", "hermes/reki", 3000);
    expect(c.unread).toBe(true);
    expect(c.updatedAt).toBe(t.updatedAt);
    expect(s.unread().map((x) => x.id)).toEqual([t.id]);
    expect(s.markRead(t.id).unread).toBe(false);
    expect(s.markUnread(t.id).unread).toBe(true);
    const d = s.create({ title: "済み" }, "app", 1000);
    s.setStatusBy(d.id, "done", "", "app");
    expect(s.markUnread(d.id).unread).toBe(false);
    expect(() => s.markUnread(9999)).toThrow();
  });

  test("状態を付けて入れた計画の段・子（todo / 古い doing）は既読の Todo", () => {
    const s = fresh();
    expect(s.upsert(mail({ key: "a", status: "todo" }), "x", 1000).task).toMatchObject({ status: "todo", unread: false });
    expect(s.upsert(mail({ key: "b", status: "doing" }), "x", 1000).task).toMatchObject({ status: "todo", unread: false });
  });

  test("古い状態名（inbox・doing）は Todo として受ける。エージェントが inbox に戻そうとしても Todo のまま", () => {
    const s = fresh();
    const t = s.create({ title: "x" }, "app", 1000);
    expect(s.setStatusBy(t.id, "doing", "", "reki", 2000).status).toBe("todo");
    expect(s.setStatusBy(t.id, "done", "", "reki", 3000).status).toBe("done");
    expect(s.setStatusBy(t.id, "inbox", "", "reki", 4000).status).toBe("todo");
    expect(() => s.setStatusBy(t.id, "waiting", "", "reki", 5000)).toThrow(/todo・done/);
  });

  test("期日なしは7日後に見直し。期日をつけると見直しは無い。外すと数え直し", () => {
    const s = fresh();
    const now = Date.parse("2026-12-26T03:00:00Z");
    const t = s.create({ title: "構想" }, "app", now);
    expect(t.reviewAt).toBe("2027-01-02");
    const d = s.update(t.id, { due: "2027-02-01" }, "app", now + 1000);
    expect(d).toMatchObject({ reviewAt: null, slept: false });
    const e = s.update(t.id, { due: null }, "app", now + 10 * DAY);
    expect(e.reviewAt).toBe("2027-01-12");
    expect(s.create({ title: "期日あり", due: "2027-03-01" }, "app", now).reviewAt).toBeNull();
  });

  test("寝かせる（sleepUntil）と、その日まで見直しを先送りする。起こす（null）と今日から数え直す。期日があれば寝かせない", () => {
    const s = fresh();
    const now = Date.parse("2026-12-26T03:00:00Z");
    const t = s.create({ title: "構想" }, "app", now);
    const z = s.update(t.id, { sleepUntil: "2027-03-01" }, "app", now + 1000);
    expect(z).toMatchObject({ reviewAt: "2027-03-01", slept: true });
    expect(s.events(t.id)[0].text).toContain("寝かせた");
    const w = s.update(t.id, { sleepUntil: null }, "app", now + 2 * DAY);
    expect(w).toMatchObject({ reviewAt: "2027-01-04", slept: false });
    expect(() => s.update(t.id, { sleepUntil: "来週" }, "app", now + 3 * DAY)).toThrow(/YYYY-MM-DD/);
    expect(s.update(t.id, { sleepUntil: "2027-03-01", due: "2027-01-10" }, "app", now + 3 * DAY)).toMatchObject({ reviewAt: null, slept: false });
  });

  test("開いて既読にするだけの変更でも保存され、未読が消える。完了にしても既読になる", () => {
    const s = fresh();
    const t = s.upsert(mail(), "hermes/default", 1000).task;
    expect(s.update(t.id, { status: "done" }, "app", 2000)).toMatchObject({ status: "done", unread: false, reviewAt: null });
  });

  test("完了のあと新しい動きが来て戻ったものは、未読の Todo で、見直しは数え直し", () => {
    const s = fresh();
    const t = s.upsert(mail({ eventAt: 1000 }), "hermes/default", 1000).task;
    s.markRead(t.id);
    s.decide(t.id, "done", "", "app", 2000);
    const r = s.upsert(mail({ eventAt: 5000 }), "hermes/default", 6000);
    expect(r).toMatchObject({ action: "reopened", task: { status: "todo", unread: true, reviewAt: "1970-01-08" } });
  });

  test("今日 Done にしたものだけ取れる（doneFrom）", () => {
    const s = fresh();
    const a = s.create({ title: "昨日" }, "app", 1000);
    const b = s.create({ title: "今日" }, "app", 1000);
    s.update(a.id, { status: "done" }, "app", 2000);
    s.update(b.id, { status: "done" }, "app", 9000);
    expect(s.view({ status: ["done"], doneFrom: 5000 }).tasks.map((t) => t.title)).toEqual(["今日"]);
    expect(s.view({ status: ["done"] }).tasks.length).toBe(2);
  });
});
