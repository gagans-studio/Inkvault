import { describe, expect, test } from "bun:test";
import { normalizeChoices, choiceId, choiceIndex } from "../src/shared/choices";

describe("カードの選択肢の整え方", () => {
  test("3つまで・空と重複は捨てる・指示が無ければラベルが指示", () => {
    const r = normalizeChoices(["A", { label: " B ", instruction: "b" }, { label: "" }, "A", "C", "D"]);
    expect(r).toEqual([{ label: "A", instruction: "A" }, { label: "B", instruction: "b" }, { label: "C", instruction: "C" }]);
    expect(normalizeChoices("x")).toEqual([]);
    expect(normalizeChoices({ label: "x" })).toEqual([]);
  });
  test("id の往復。範囲外は -1", () => {
    expect([0, 1, 2].map((i) => choiceIndex(choiceId(i)))).toEqual([0, 1, 2]);
    expect(choiceIndex("choice-4")).toBe(-1);
    expect(choiceIndex("mine")).toBe(-1);
  });
});
