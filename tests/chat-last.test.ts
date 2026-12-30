import { describe, expect, test } from "bun:test";
import { creatorAgent, lastAgent, lastSession, rememberAgent, rememberSession } from "../src/web/chat-last";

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

describe("タスクを立ち上げたエージェントが、最初の相手", () => {
  const ids = ["mica", "reki", "ao"];
  test("名乗り（hermes/reki）や大文字小文字でも、話せる相手に当てる。人（app）は当てない", () => {
    expect(creatorAgent("reki", ids)).toBe("reki");
    expect(creatorAgent("hermes/Reki", ids)).toBe("reki");
    expect(creatorAgent("app", ids)).toBeNull();
    expect(creatorAgent("kanban", ids)).toBeNull();
    expect(creatorAgent(undefined, ids)).toBeNull();
  });
  test("順番: そのタスクで最後に話した相手 → 立ち上げた相手 → 全体の最後の相手", () => {
    const s = mem();
    rememberAgent(s, 9, "mica"); // 全体の最後は mica
    expect(lastAgent(s, 1, ids, "reki")).toBe("reki");
    expect(lastAgent(s, 1, ids, "app")).toBe("mica");
    rememberAgent(s, 1, "ao");
    expect(lastAgent(s, 1, ids, "reki")).toBe("ao");
    // 立ち上げた相手がいま話せなければ、全体の最後へ
    expect(lastAgent(s, 2, ["mica", "ao"], "reki")).toBe("ao");
  });
});

describe("chat の会話（セッション）の番号", () => {
  test("相手・タスクごとに最後に見ていた会話を開く。無い・範囲外なら最新", () => {
    const s = mem();
    expect(lastSession(s, 1, "reki", 3)).toBe(3);
    rememberSession(s, 1, "reki", 2);
    expect(lastSession(s, 1, "reki", 3)).toBe(2);
    expect(lastSession(s, 1, "ao", 3)).toBe(3);
    expect(lastSession(s, 2, "reki", 3)).toBe(3);
    expect(lastSession(s, 1, "reki", 1)).toBe(1);
    s.setItem("inkvault-chat-session:1:reki", "abc");
    expect(lastSession(s, 1, "reki", 3)).toBe(3);
  });
});
