import { describe, expect, test } from "bun:test";
import { cardPath, taskIdOfCardKey } from "../src/shared/card-path";

describe("カードの行き先（カードの画面は廃止。タスクの詳細へ）", () => {
  test("apptask:<番号> はタスクの詳細（#/todo/<番号>）", () => {
    expect(taskIdOfCardKey("apptask:1721")).toBe(1721);
    expect(cardPath("apptask:1721")).toBe("#/todo/1721");
  });
  test("形が違う key（古いリンク・壊れた値）は一覧に落とす", () => {
    for (const k of ["task:k1", "apptask:", "apptask:x", "apptask:1/../2", "", "apptask:1234567890123456"]) expect(cardPath(k)).toBe("#/");
  });
});
