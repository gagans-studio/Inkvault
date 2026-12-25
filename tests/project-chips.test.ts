import { describe, expect, test } from "bun:test";
import { chipLevels } from "../src/web/ProjectChips";

const names = ["仕事", "仕事/A社", "仕事/B社/見積", "私用"];
const paths = (rows: { path: string }[]) => rows.map((n) => n.path);

describe("ホームのプロジェクトの絞り込み（ネストは束に畳む）", () => {
  test("何も選んでいなければ、最上位だけ。ネストは束の中に畳まれている", () => {
    const l = chipLevels(names, null);
    expect(l).toHaveLength(1);
    expect(paths(l[0])).toEqual(["仕事", "私用"]);
  });
  test("束を選ぶと、その中身が下の段に出る。さらに選ぶと、もう一段", () => {
    expect(chipLevels(names, "仕事").map(paths)).toEqual([["仕事", "私用"], ["仕事/A社", "仕事/B社"]]);
    expect(chipLevels(names, "仕事/B社").map(paths)).toEqual([["仕事", "私用"], ["仕事/A社", "仕事/B社"], ["仕事/B社/見積"]]);
  });
  test("中身の無いものを選んでも、段は増えない", () => {
    expect(chipLevels(names, "私用")).toHaveLength(1);
    expect(chipLevels(names, "仕事/A社")).toHaveLength(2);
  });
});
