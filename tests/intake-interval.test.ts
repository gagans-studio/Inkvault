import { expect, test } from "bun:test";
import { intakeIntervalSec, intervalLabel } from "../src/server/config";

test("秒の指定が先、無ければ分、どちらも無ければ300秒", () => {
  expect(intakeIntervalSec("15", "1")).toBe(15);
  expect(intakeIntervalSec(undefined, "2")).toBe(120);
  expect(intakeIntervalSec(undefined, undefined)).toBe(300);
  expect(intakeIntervalSec("", "")).toBe(300);
  expect(intakeIntervalSec("abc", "x")).toBe(300);
});

test("10〜3600秒に収める", () => {
  expect(intakeIntervalSec("1", undefined)).toBe(10);
  expect(intakeIntervalSec("99999", undefined)).toBe(3600);
  expect(intakeIntervalSec("-5", undefined)).toBe(300);
});

test("表示は割り切れれば分、それ以外は秒", () => {
  expect(intervalLabel(15)).toBe("15 秒");
  expect(intervalLabel(300)).toBe("5 分");
  expect(intervalLabel(90)).toBe("90 秒");
});
