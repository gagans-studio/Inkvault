import { describe, expect, test } from "bun:test";
import { lastAgent, rememberAgent } from "../src/web/chat-last";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe("chat の前回の相手", () => {
  test("タスクごとに、最後に選んだ相手を開く", () => {
    const s = mem();
    const ids = ["mica", "reki", "ao"];
    rememberAgent(s, 1, "reki");
    rememberAgent(s, 2, "ao");
    expect(lastAgent(s, 1, ids)).toBe("reki");
    expect(lastAgent(s, 2, ids)).toBe("ao");
    rememberAgent(s, 1, "mica");
    expect(lastAgent(s, 1, ids)).toBe("mica");
    expect(lastAgent(s, 2, ids)).toBe("ao");
  });

  test("まだ開いたことのないタスクは、全体で最後に選んだ相手。何も無ければ選んでもらう", () => {
    const s = mem();
    expect(lastAgent(s, 5, ["mica"])).toBeNull();
    rememberAgent(s, 1, "reki");
    expect(lastAgent(s, 5, ["mica", "reki"])).toBe("reki");
  });

  test("いない相手は飛ばして、次の候補へ", () => {
    const s = mem();
    rememberAgent(s, 1, "reki");
    rememberAgent(s, 2, "mica");
    expect(lastAgent(s, 1, ["mica"])).toBe("mica");
    expect(lastAgent(s, 1, ["ao"])).toBeNull();
  });
});
