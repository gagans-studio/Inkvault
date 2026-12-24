import { describe, expect, test } from "bun:test";

describe("リリースノート", () => {
  test("今の版の名前を引ける。版の番号は新しい順", async () => {
    const { RELEASE_NOTES, versionName } = await import("../src/shared/release-notes");
    expect(versionName("2.0.0")).toBe("さらなる高みへ");
    expect(versionName("4.0.0")).toBe("更なる高みへ");
    expect(versionName("4.0.12")).toBe("更なる高みへ");
    expect(versionName("9.9.9")).toBe("");
    const nums = RELEASE_NOTES.map((n) => Number(n.version));
    expect(nums).toEqual([...nums].sort((a, b) => b - a));
    for (const n of RELEASE_NOTES) expect(n.items.length).toBeGreaterThan(0);
  });
});

describe("変更の記録", () => {
  test("CHANGELOG.md は、リリースノートから作ったものと同じ", async () => {
    const { renderChangelog } = await import("../src/shared/release-notes");
    expect(await Bun.file("CHANGELOG.md").text()).toBe(renderChangelog());
  });
});
