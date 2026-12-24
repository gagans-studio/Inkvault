import { describe, expect, test } from "bun:test";
import { layout } from "../src/web/topbar";

describe("円メニューの並び", () => {
  test("内側＝Tasks・Memos・Vault、外側＝そのほか全部。内側のほうがボタンに近く、全部が画面の中に収まる（右寄りのボタン）", () => {
    (globalThis as { innerWidth: number }).innerWidth = 412;
    const cx = 380;
    const cy = 26;
    const p = layout(cx, cy);
    expect(p.slice(0, 3).map((x) => x.m.label)).toEqual(["Tasks", "Memos", "Vault"]);
    expect(p.slice(3).map((x) => x.m.label)).toEqual(["Inbox", "Habits", "Stats", "Projects", "Report", "Settings"]);
    const d = (x: (typeof p)[number]) => Math.hypot(x.x - cx, x.y - cy);
    expect(Math.max(...p.slice(0, 3).map(d))).toBeLessThan(Math.min(...p.slice(3).map(d)));
    for (const x of p) {
      expect(x.x - x.size / 2).toBeGreaterThanOrEqual(0);
      expect(x.x + x.size / 2).toBeLessThanOrEqual(412);
      expect(x.y - x.size / 2).toBeGreaterThanOrEqual(0);
    }
    // 重ならない
    for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) expect(Math.hypot(p[i].x - p[j].x, p[i].y - p[j].y)).toBeGreaterThanOrEqual((p[i].size + p[j].size) / 2);
  });
  test("左寄りのボタンなら右下へ開く（真下の列は、ほぼボタンの真下）", () => {
    (globalThis as { innerWidth: number }).innerWidth = 412;
    const p = layout(30, 26);
    expect(p.every((x) => x.x >= 30 - 10)).toBe(true);
  });
});
