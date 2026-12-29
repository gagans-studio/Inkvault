import { describe, expect, test } from "bun:test";
import type { ReplyMessage } from "../src/shared/beeper-chat";
import { applyReaction } from "../src/web/reply-view";

const msg = (id: string, reactions: ReplyMessage["reactions"] = []): ReplyMessage => ({ id, sender: "x", mine: false, text: "t", at: "2026-12-29T01:00:00Z", type: "TEXT", replyTo: null, reactions, attachments: [] });

describe("押したリアクションを先に表示へ当てる", () => {
  test("付ける: 無ければ足す。相手がすでに付けていれば数を増やして自分の印を付ける。二重には足さない", () => {
    const a = applyReaction([msg("1"), msg("2")], "1", "👍", true);
    expect(a[0].reactions).toEqual([{ key: "👍", count: 1, mine: true }]);
    expect(a[1].reactions).toEqual([]);
    const b = applyReaction([msg("1", [{ key: "👍", count: 1, mine: false }])], "1", "👍", true);
    expect(b[0].reactions).toEqual([{ key: "👍", count: 2, mine: true }]);
    expect(applyReaction(b, "1", "👍", true)).toEqual(b);
  });
  test("外す: 自分の分だけ引く。0 になれば消す。自分が付けていないものは変えない", () => {
    expect(applyReaction([msg("1", [{ key: "👍", count: 2, mine: true }])], "1", "👍", false)[0].reactions).toEqual([{ key: "👍", count: 1, mine: false }]);
    expect(applyReaction([msg("1", [{ key: "👍", count: 1, mine: true }])], "1", "👍", false)[0].reactions).toEqual([]);
    const other = [msg("1", [{ key: "👍", count: 1, mine: false }])];
    expect(applyReaction(other, "1", "👍", false)).toEqual(other);
  });
  test("元の配列は変えない", () => {
    const src = [msg("1")];
    applyReaction(src, "1", "❤️", true);
    expect(src[0].reactions).toEqual([]);
  });
});
