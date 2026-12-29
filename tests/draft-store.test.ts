import { describe, expect, test } from "bun:test";
import { loadChatInput, loadReplyInput, saveChatInput, saveReplyInput } from "../src/web/draft-store";
import { closedHeight, HEAD, restoreHeights, settle, topHeight } from "../src/web/FolderDock";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), size: () => m.size };
};

describe("入力欄の書きかけを残す", () => {
  test("タスク・相手ごとに別。空にしたら消える", () => {
    const s = mem();
    saveChatInput(1, "reki", "下書き", s);
    saveChatInput(1, "mica", "別の相手", s);
    saveChatInput(2, "reki", "別のタスク", s);
    expect(loadChatInput(1, "reki", s)).toBe("下書き");
    expect(loadChatInput(1, "mica", s)).toBe("別の相手");
    expect(loadChatInput(2, "reki", s)).toBe("別のタスク");
    saveChatInput(1, "reki", "  ", s);
    expect(loadChatInput(1, "reki", s)).toBe("");
    expect(s.size()).toBe(2);
  });
  test("返信欄はタスクごと。chat とは混ざらない", () => {
    const s = mem();
    saveReplyInput(7, "返信です", s);
    saveChatInput(7, "reki", "チャット", s);
    expect(loadReplyInput(7, s)).toBe("返信です");
    expect(loadReplyInput(8, s)).toBe("");
    saveReplyInput(7, "", s);
    expect(loadReplyInput(7, s)).toBe("");
    expect(loadChatInput(7, "reki", s)).toBe("チャット");
  });
  test("localStorage が使えなくても落ちない", () => {
    expect(loadChatInput(1, "reki")).toBe("");
    expect(() => saveChatInput(1, "reki", "x")).not.toThrow();
  });
});

describe("付箋の高さの記憶", () => {
  const ids = ["agent", "chat", "meta", "log"];
  test("記憶が無ければ全部畳んだまま", () => {
    expect(restoreHeights(null, ids, 700)).toEqual(ids.map((_, i) => closedHeight(i, 4)));
  });
  test("開いていた付箋を戻す。手前を開いていれば、奥も重なりの分だけ上がる", () => {
    const h = restoreHeights({ meta: 300 }, ids, 700);
    expect(h[2]).toBe(300);
    expect(h[1]).toBe(300 + HEAD);
    expect(h[0]).toBe(300 + 2 * HEAD);
    expect(h[3]).toBe(closedHeight(3, 4));
  });
  test("無くなった付箋・壊れた値は無視。画面より高い値は収める", () => {
    const h = restoreHeights({ nope: 400, agent: Number.NaN, log: 99999 }, ids, 700);
    expect(h[3]).toBeLessThanOrEqual(700 - 3 * HEAD);
    for (let i = 0; i < 3; i++) expect(h[i]).toBeGreaterThanOrEqual(h[i + 1] + HEAD);
  });
});

describe("左の矢印: そのカードを一番上まで", () => {
  test("どの付箋でも、一番上まで伸ばすと、奥のカードは重なりの分だけ上がり、手前は畳んだまま", () => {
    const n = 4;
    const max = 700;
    for (let i = 0; i < n; i++) {
      const h = settle(Array.from({ length: n }, (_, k) => closedHeight(k, n)), i, topHeight(i, max), max);
      expect(h[i]).toBe(max - i * HEAD);
      for (let k = 0; k < n - 1; k++) expect(h[k]).toBeGreaterThanOrEqual(h[k + 1] + HEAD);
      expect(h[0]).toBeLessThanOrEqual(max);
      for (let k = i + 1; k < n; k++) expect(h[k]).toBeLessThanOrEqual(h[k - 1] - HEAD);
    }
  });
});
