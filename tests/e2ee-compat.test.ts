// 改名前（Plasmod）の暗号で作った鍵束・暗号文が、Inkvault でも開けること。
// 暗号の区切り文字列（plasmod-e2e:v1: / plasmod-keyring:v1: / plasmod-memo:v1:）を改名すると、
// すでに保存されたメモが二度と開けなくなる。このテストはその改名を防ぐ。
import { describe, expect, test } from "bun:test";
import { decryptBody, ENVELOPE_PREFIX, isEnvelope, parseKeyring, unlockKeyring } from "../src/shared/memo-crypto";
import fx from "./fixtures/plasmod-e2ee-compat.json";

describe("改名前の E2EE との互換", () => {
  test("暗号文の目印は plasmod-e2e:v1: のまま", () => {
    expect(ENVELOPE_PREFIX).toBe("plasmod-e2e:v1:");
    expect(isEnvelope(fx.envelope)).toBe(true);
  });

  test("パスワードで鍵束を開き、本文を戻せる", async () => {
    const master = await unlockKeyring(parseKeyring(fx.keyring), { kind: "password", password: fx.password });
    expect(await decryptBody(master, fx.memoId, fx.envelope)).toBe(fx.plain);
  });

  test("回復コードでも開ける", async () => {
    const master = await unlockKeyring(parseKeyring(fx.keyring), { kind: "recovery", code: fx.recoveryCode });
    expect(await decryptBody(master, fx.memoId, fx.envelope)).toBe(fx.plain);
  });
});
