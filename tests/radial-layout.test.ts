import { describe, expect, test } from "bun:test";
import { hit, layout } from "../src/web/topbar";

describe("扇形メニューの並び", () => {
  test("内側の輪＝Tasks・Memos・Vault、外側の輪＝そのほか全部（Inbox は扇に入れない）。輪は重ならず、全部が画面の中に収まる（右寄りのボタン）", () => {
    (globalThis as { innerWidth: number }).innerWidth = 412;
    const cx = 380;
    const cy = 26;
    const p = layout(cx, cy);
    expect(p.slice(0, 3).map((x) => x.m.label)).toEqual(["Tasks", "Memos", "Vault"]);
    expect(p.slice(3).map((x) => x.m.label)).toEqual(["Habits", "Stats", "Projects", "Report", "Settings"]);
    // 内側の輪の外縁＝外側の輪の内縁（間が空かない）。角度は四分円を均等に分ける
    expect(new Set(p.slice(0, 3).map((x) => x.r1))).toEqual(new Set(p[3].r0 === p[0].r1 ? [p[3].r0] : []));
    expect(p[0].a0).toBe(90);
    expect(p[2].a1).toBe(180);
    expect(p[3].a0).toBe(90);
    expect(p[7].a1).toBe(180);
    for (let i = 1; i < 3; i++) expect(p[i].a0).toBe(p[i - 1].a1);
    // 扇の中心（アイコンを置く点）も画面の中
    for (const x of p) {
      expect(x.x).toBeGreaterThan(0);
      expect(x.x).toBeLessThan(412);
      expect(x.y).toBeGreaterThan(0);
    }
    // 外縁も、画面の左端に収まる（右寄りのボタンは、左下へ開く）
    expect(cx - Math.max(...p.map((x) => x.r1))).toBeGreaterThanOrEqual(0);
  });
  test("左寄りのボタンなら右下へ開く", () => {
    (globalThis as { innerWidth: number }).innerWidth = 412;
    const p = layout(30, 26);
    expect(p.every((x) => x.x >= 30)).toBe(true);
  });
  test("指の位置から、どの扇かが穴なく決まる（中心の円の内側と、外側の外は無し）", () => {
    (globalThis as { innerWidth: number }).innerWidth = 412;
    const cx = 380;
    const cy = 26;
    const p = layout(cx, cy);
    p.forEach((x, i) => expect(hit(cx, cy, x.x, x.y)).toBe(i));
    expect(hit(cx, cy, cx, cy)).toBeNull(); // 中心
    expect(hit(cx, cy, cx - 400, cy + 10)).toBeNull(); // 遠すぎる
    expect(hit(cx, cy, cx + 5, cy + 100)).toBeNull(); // ボタンの反対側（画面の外側）
    // 内側の輪と外側の輪の境目の両側は、それぞれの輪に当たる
    const m = p[0].r1;
    expect(hit(cx, cy, cx - (m - 1) * Math.cos(Math.PI / 4), cy + (m - 1) * Math.sin(Math.PI / 4))).toBeLessThan(3);
    expect(hit(cx, cy, cx - (m + 1) * Math.cos(Math.PI / 4), cy + (m + 1) * Math.sin(Math.PI / 4))).toBeGreaterThanOrEqual(3);
  });
});
