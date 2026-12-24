import { describe, expect, test } from "bun:test";
import { biometricName } from "../src/web/owner-auth";

describe("生体認証の名前", () => {
  test("端末の名前があればそれ、無ければ種類から", () => {
    expect(biometricName({ setting: "顔認証と指紋認証", fingerprint: true, face: true })).toBe("顔認証と指紋認証");
    expect(biometricName({ fingerprint: true, face: true })).toBe("指紋・顔");
    expect(biometricName({ face: true })).toBe("顔");
    expect(biometricName({ fingerprint: true })).toBe("指紋");
    expect(biometricName(null)).toBe("生体認証（指紋・顔）");
  });
});
