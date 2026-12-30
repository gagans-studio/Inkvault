// vault（E2EE）段3: 鍵束・本文の暗号化（shared/memo-crypto）と、サーバー側の取り扱い（memos.ts）
import { describe, expect, test } from "bun:test";
import {
  addPrf,
  changePassword,
  createKeyring,
  CryptoError,
  decryptBody,
  encryptBody,
  ENVELOPE_PREFIX,
  isEnvelope,
  parseKeyring,
  recoveryCodeFrom,
  recoveryCodeParse,
  removePrf,
  renewRecovery,
  unlockKeyring,
} from "../src/shared/memo-crypto";
import { MemoStore, moveSecretMemosToVault } from "../src/server/memos";
import { ProjectStore } from "../src/server/projects";
import { Store } from "../src/server/store";
import { TaskStore } from "../src/server/tasks";

const fresh = () => new MemoStore(new Store(":memory:").db, "vault");
const PW = "ひみつの合言葉 2026";

describe("鍵束と本文の暗号", () => {
  test("作る→パスワード・回復コードのどちらでも開き、本文を暗号化して戻せる", async () => {
    const made = await createKeyring(PW);
    expect(made.keyring.wraps.map((w) => w.kind)).toEqual(["password", "recovery"]);
    // 鍵束にも、回復コードにも、鍵の生の値は入らない（暗号文と塩だけ）
    expect(JSON.stringify(made.keyring)).not.toContain(made.recoveryCode);

    const enc = await encryptBody(made.master, 7, "パスワード: hunter2");
    expect(isEnvelope(enc)).toBe(true);
    expect(enc.startsWith(ENVELOPE_PREFIX)).toBe(true);
    expect(enc).not.toContain("hunter2");
    // 同じ本文でも暗号文は毎回違う（IV）
    expect(await encryptBody(made.master, 7, "パスワード: hunter2")).not.toBe(enc);

    const viaPw = await unlockKeyring(made.keyring, { kind: "password", password: PW });
    expect(await decryptBody(viaPw, 7, enc)).toBe("パスワード: hunter2");
    // 全角半角のゆれ（NFKC）で開けなくならない
    const viaWidth = await unlockKeyring(made.keyring, { kind: "password", password: "ひみつの合言葉　２０２６" });
    expect(await decryptBody(viaWidth, 7, enc)).toBe("パスワード: hunter2");
    // 回復コードは、小文字・空白・ハイフン抜けでも開く
    const viaCode = await unlockKeyring(made.keyring, { kind: "recovery", code: made.recoveryCode.toLowerCase().replace(/-/g, " ") });
    expect(await decryptBody(viaCode, 7, enc)).toBe("パスワード: hunter2");
  }, 20_000);

  test("違うパスワード・違う回復コード・別のメモの id・壊れた暗号文は開けない", async () => {
    const made = await createKeyring(PW);
    const enc = await encryptBody(made.master, 7, "秘密");
    await expect(unlockKeyring(made.keyring, { kind: "password", password: "ちがう合言葉です" })).rejects.toBeInstanceOf(CryptoError);
    await expect(unlockKeyring(made.keyring, { kind: "recovery", code: recoveryCodeFrom(new Uint8Array(20)) })).rejects.toBeInstanceOf(CryptoError);
    // 暗号文を別のメモに差し替えても開けない
    await expect(decryptBody(made.master, 8, enc)).rejects.toBeInstanceOf(CryptoError);
    // 別の鍵束の鍵でも開けない
    const other = await createKeyring("べつの合言葉です");
    await expect(decryptBody(other.master, 7, enc)).rejects.toBeInstanceOf(CryptoError);
    // 1 文字変えると開けない（改ざん検知）
    const i = ENVELOPE_PREFIX.length + 30;
    const tampered = enc.slice(0, i) + (enc[i] === "A" ? "B" : "A") + enc.slice(i + 1);
    await expect(decryptBody(made.master, 7, tampered)).rejects.toBeInstanceOf(CryptoError);
    await expect(decryptBody(made.master, 7, "平文です")).rejects.toBeInstanceOf(CryptoError);
  }, 20_000);

  test("短いメモパスワードは断る", async () => {
    await expect(createKeyring("1234567")).rejects.toThrow("8 文字以上");
  });

  test("パスワード変更・回復コードの作り直し・指紋（PRF）の追加と取り外し", async () => {
    const made = await createKeyring(PW);
    const enc = await encryptBody(made.master, 3, "本文");

    const ring2 = await changePassword(made.keyring, { kind: "password", password: PW }, "あたらしい合言葉です");
    await expect(unlockKeyring(ring2, { kind: "password", password: PW })).rejects.toBeInstanceOf(CryptoError);
    expect(await decryptBody(await unlockKeyring(ring2, { kind: "password", password: "あたらしい合言葉です" }), 3, enc)).toBe("本文");
    // 回復コードは変わらず使える（同じ MK なので、前に暗号化した本文も開く）
    expect(await decryptBody(await unlockKeyring(ring2, { kind: "recovery", code: made.recoveryCode }), 3, enc)).toBe("本文");

    const renewed = await renewRecovery(ring2, { kind: "password", password: "あたらしい合言葉です" });
    expect(renewed.recoveryCode).not.toBe(made.recoveryCode);
    await expect(unlockKeyring(renewed.keyring, { kind: "recovery", code: made.recoveryCode })).rejects.toBeInstanceOf(CryptoError);
    expect(await decryptBody(await unlockKeyring(renewed.keyring, { kind: "recovery", code: renewed.recoveryCode }), 3, enc)).toBe("本文");

    // 指紋: PRF の値（32 バイト）で開く。違う値では開けない
    const secret = crypto.getRandomValues(new Uint8Array(32));
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const ring3 = await addPrf(renewed.keyring, { kind: "recovery", code: renewed.recoveryCode }, "cred-1", secret, salt, "Nothing Phone");
    expect(ring3.wraps.map((w) => w.kind)).toEqual(["password", "recovery", "prf"]);
    expect(await decryptBody(await unlockKeyring(ring3, { kind: "prf", credId: "cred-1", secret }), 3, enc)).toBe("本文");
    await expect(unlockKeyring(ring3, { kind: "prf", credId: "cred-1", secret: crypto.getRandomValues(new Uint8Array(32)) })).rejects.toBeInstanceOf(CryptoError);
    await expect(unlockKeyring(ring3, { kind: "prf", credId: "cred-2", secret })).rejects.toBeInstanceOf(CryptoError);
    // 取り外すとパスワードだけに戻る
    expect(removePrf(ring3, "cred-1").wraps.map((w) => w.kind)).toEqual(["password", "recovery"]);
    // 鍵束は JSON にして戻しても使える（サーバーを通る）
    expect(parseKeyring(JSON.parse(JSON.stringify(ring3))).wraps.length).toBe(3);
  }, 30_000);

  test("鍵束の形が壊れていたら使わない", async () => {
    const made = await createKeyring(PW);
    const bad = (f: (r: any) => void) => {
      const r = JSON.parse(JSON.stringify(made.keyring));
      f(r);
      return () => parseKeyring(r);
    };
    expect(bad((r) => (r.v = 2))).toThrow(CryptoError);
    expect(bad((r) => (r.wraps = []))).toThrow(CryptoError);
    expect(bad((r) => (r.wraps[0].iter = 10))).toThrow(CryptoError); // 回数を下げて弱くする改ざん
    expect(bad((r) => (r.wraps[1].kind = "password"))).toThrow(CryptoError); // パスワードの包みは 1 つだけ
    expect(bad((r) => (r.wraps.push({ kind: "x", iv: "a", ct: "a" })))).toThrow(CryptoError);
  });

  test("回復コードは 32 文字（160 ビット）で、往復できる", () => {
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    const code = recoveryCodeFrom(bytes);
    expect(code.replace(/-/g, "").length).toBe(32);
    expect(Array.from(recoveryCodeParse(code))).toEqual(Array.from(bytes));
    expect(() => recoveryCodeParse("ABCD")).toThrow(CryptoError);
  });
});

describe("サーバーの vault", () => {
  const env = async (id: number, text = "秘密の本文") => encryptBody((await createKeyring(PW)).master, id, text);
  const both = () => {
    const store = new Store(":memory:");
    return { store, memos: new MemoStore(store.db), vault: new MemoStore(store.db, "vault") };
  };

  test("作ると本文は空・暗号文だけ書ける・題とタグは平文・一覧には本文が出ない", async () => {
    const { vault: v } = both();
    const m = v.create({ title: "銀行", tags: ["お金"], project: "私用/銀行" }, "app", 1000);
    expect(m).toMatchObject({ title: "銀行", body: "", secret: true, kind: "item", tags: ["お金"], project: "私用/銀行" });
    const cipher = await env(m.id);
    expect(() => v.update(m.id, { body: "平文のまま" }, "app", 2000)).toThrow("暗号文");
    expect(() => v.update(m.id, { body: cipher }, "hermes/default", 2000)).toThrow("画面からだけ");
    const w = v.update(m.id, { body: cipher }, "app", 2000);
    expect(w.body).toBe(cipher);
    expect(v.list({ q: "銀行" }).memos[0]).toMatchObject({ id: m.id, secret: true, excerpt: "", tags: ["お金"], kind: "item" });
    // 本文（暗号文）では当たらない
    expect(v.list({ q: ENVELOPE_PREFIX.slice(0, 8) }).memos).toEqual([]);
    expect(() => v.append(m.id, "追記", "hermes/default", 3000)).toThrow("足せない");
    // 大きすぎる暗号文は断る
    expect(() => v.update(m.id, { body: ENVELOPE_PREFIX + "A".repeat(500_000) }, "app", 6000)).toThrow("大きすぎる");
  }, 20_000);

  test("メモとは別の表: 番号も一覧も混ざらない。プロジェクト・タグの名前は共通", () => {
    const { store, memos, vault } = both();
    const m = memos.create({ title: "ふつうのメモ", body: "a", project: "仕事/A社", tags: ["共通"] }, "app", 1000);
    const v = vault.create({ title: "金庫の項目", project: "仕事/A社", tags: ["共通", "金庫だけ"] }, "app", 1000);
    expect(m.id).toBe(1);
    expect(v.id).toBe(1);
    expect(memos.list().memos.map((x) => x.title)).toEqual(["ふつうのメモ"]);
    expect(vault.list().memos.map((x) => x.title)).toEqual(["金庫の項目"]);
    // 束を選ぶと中も入る・タグの AND/OR も同じ基準
    expect(vault.list({ projects: ["仕事"] }).memos.length).toBe(1);
    expect(vault.list({ tags: ["共通", "金庫だけ"], tagMode: "and" }).memos.length).toBe(1);
    expect(memos.list({ tags: ["共通", "金庫だけ"], tagMode: "and" }).memos.length).toBe(0);
    // アプリ全体の検索には載せない
    expect(JSON.stringify(store.db.query("SELECT * FROM search_fts").all())).not.toContain("金庫の項目");
    // 消すのは自分の側だけ
    vault.delete(v.id);
    expect(memos.get(1)?.title).toBe("ふつうのメモ");
    expect(vault.get(1)).toBeNull();
    expect(JSON.stringify(store.db.query("SELECT * FROM search_fts").all())).toContain("ふつうのメモ");
  });

  test("テンプレート: kind で分かれる。一覧で絞れる。作ったあとは変わらない", () => {
    const { vault } = both();
    const t = vault.create({ title: "ログイン情報の型", kind: "template" }, "app", 1000);
    const i = vault.create({ title: "銀行", kind: "item" }, "app", 1000);
    expect(t.kind).toBe("template");
    expect(vault.list({ kind: "template" }).memos.map((x) => x.id)).toEqual([t.id]);
    expect(vault.list({ kind: "item" }).memos.map((x) => x.id)).toEqual([i.id]);
    expect(vault.update(t.id, { title: "改名", kind: "item" }, "app", 2000).kind).toBe("template");
    // テンプレートは平文: 暗号化せずに本文を書ける（鍵なし・誰でも）。項目は今まで通り暗号文だけ
    expect(t.secret).toBeUndefined();
    expect(vault.update(t.id, { body: "ID: \nパスワード: " }, "hermes/default", 3000).body).toBe("ID: \nパスワード: ");
    expect(vault.create({ title: "型2", kind: "template", body: "最初から" }, "app", 4000).body).toBe("最初から");
    expect(() => vault.update(i.id, { body: "平文" }, "app", 5000)).toThrow("暗号文");
  });

  test("プロジェクト・タグの管理は、メモと vault の両方に効く", () => {
    const { store, memos, vault } = both();
    const tasks = new TaskStore(store.db);
    const projects = new ProjectStore(store.db, memos, tasks);
    memos.create({ title: "m", body: "a", project: "仕事/A社", tags: ["x/1"] }, "app", 1000);
    vault.create({ title: "v", project: "仕事/A社", tags: ["x/1", "y"] }, "app", 1000);
    expect(projects.all().find((p) => p.name === "仕事/A社")?.memos).toBe(2);
    expect(projects.tags().find((t) => t.name === "x/1")?.memos).toBe(2);
    // 消せない（vault の項目が残っている）
    const p = projects.all().find((x) => x.name === "仕事/A社")!;
    expect(() => projects.remove(p.id)).toThrow("2 件");
    projects.renameTag("x", "z", true);
    expect([...vault.get(1)!.tags].sort()).toEqual(["y", "z/1"]);
    expect(memos.get(1)?.tags).toEqual(["z/1"]);
    projects.removeTag("y");
    expect(vault.get(1)?.tags).toEqual(["z/1"]);
  });

  test("前の版の E2EE メモ（secret = 1）は、番号・暗号文・題・タグ・履歴ごと vault へ移る。移さないものは変わらない", async () => {
    const store = new Store(":memory:");
    const memos = new MemoStore(store.db);
    const vault = new MemoStore(store.db, "vault");
    const keep = memos.create({ title: "ふつう", body: "平文", tags: ["a"] }, "app", 1000);
    const sec = memos.create({ title: "銀行", body: "a", tags: ["お金"], project: "私用" }, "app", 1000);
    const child = memos.create({ title: "子", body: "b", parentId: sec.id }, "app", 1000);
    const cipher = await encryptBody((await createKeyring(PW)).master, sec.id, "暗証番号 4321");
    // 前の版が置いた形（memos の secret = 1）を再現する
    store.db.query("UPDATE memos SET secret = 1, body = ? WHERE id = ?").run(cipher, sec.id);
    expect(moveSecretMemosToVault(store.db, 5000)).toBe(1);
    expect(vault.get(sec.id)).toMatchObject({ id: sec.id, title: "銀行", body: cipher, tags: ["お金"], project: "私用", secret: true, kind: "item" });
    expect(vault.history(sec.id).length).toBeGreaterThan(0);
    expect(memos.get(sec.id)).toBeNull();
    expect(memos.get(keep.id)?.body).toBe("平文");
    // 子は親の親（ここでは一番上）へ繋ぎ直る。端末の同期に載る
    expect(memos.get(child.id)?.parentId).toBeNull();
    expect(memos.changedSince(4000).map((m) => m.id)).toContain(child.id);
    expect(memos.deletedSince(0)).toContain(sec.id);
    // DB のどこにも、平文の本文は無い・もう一度走らせても何も起きない
    expect(moveSecretMemosToVault(store.db, 6000)).toBe(0);
    // 新しい vault の項目は、移した番号とぶつからない
    expect(vault.create({ title: "新" }, "app", 7000).id).toBeGreaterThan(sec.id);
  }, 20_000);

  test("vault も端末の同期に載る: 変わった項目（暗号文のまま）と消した項目の番号が取れ、メモとは混ざらない", async () => {
    const { memos, vault: v } = both();
    const m = memos.create({ title: "メモ", body: "平文" }, "app", 1000);
    const a = v.create({ title: "項目", kind: "item" }, "app", 1000);
    const cipher = await encryptBody((await createKeyring(PW)).master, a.id, "秘密");
    v.update(a.id, { title: "項目", body: cipher }, "app", 2000);
    const t = v.create({ title: "雛形", kind: "template" }, "app", 3000);
    expect(v.changedSince(0).map((x) => [x.id, x.body, x.kind])).toEqual([[a.id, cipher, "item"], [t.id, "", "template"]]);
    expect(v.changedSince(2500).map((x) => x.id)).toEqual([t.id]);
    expect(memos.changedSince(0).map((x) => x.id)).toEqual([m.id]);
    v.delete(a.id, 4000);
    expect(v.deletedSince(0)).toEqual([a.id]);
    expect(memos.deletedSince(0)).toEqual([]);
  });

  test("鍵束: 最初は無い・置ける・替えるには今の更新時刻が要る・形が違えば断る", async () => {
    const s = fresh();
    expect(s.keyring()).toBeNull();
    const a = (await createKeyring(PW)).keyring;
    const { updatedAt } = s.putKeyring(a, undefined, 1000);
    expect(s.keyring()).toEqual({ keyring: a, updatedAt });
    // すでにあるのに、基準なし・古い基準では上書きできない
    expect(() => s.putKeyring(a, undefined)).toThrow("ほかで変えられています");
    expect(() => s.putKeyring(a, updatedAt - 1)).toThrow("ほかで変えられています");
    const b = await changePassword(a, { kind: "password", password: PW }, "べつの合言葉です");
    expect(s.putKeyring(b, updatedAt, 2000).updatedAt).toBeGreaterThan(updatedAt);
    expect(() => s.putKeyring({ v: 1, wraps: [] }, 2000)).toThrow();
    // 鍵束は同期（changedSince）には載らない
    expect(JSON.stringify(s.changedSince(0))).not.toContain("wraps");
  }, 30_000);

  test("APK の指紋開錠: iv + 暗号文（60 バイト）の塩を持つ prf の包みでも、鍵束の検証を通り、開ける", async () => {
    const made = await createKeyring(PW);
    const secret = crypto.getRandomValues(new Uint8Array(32));
    const blob = crypto.getRandomValues(new Uint8Array(60));
    const ring = await addPrf(made.keyring, { kind: "password", password: PW }, "inkvault-memo-test", secret, blob, "この端末（APK）");
    const back = parseKeyring(JSON.parse(JSON.stringify(ring)));
    const mk = await unlockKeyring(back, { kind: "prf", credId: "inkvault-memo-test", secret });
    expect(mk).toBeTruthy();
    // 長すぎる塩は断る
    const bad = JSON.parse(JSON.stringify(ring));
    bad.wraps.find((w: { kind: string }) => w.kind === "prf").salt = "A".repeat(200);
    expect(() => parseKeyring(bad)).toThrow();
  }, 30_000);
});
