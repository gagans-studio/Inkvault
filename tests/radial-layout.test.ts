import { describe, expect, test } from "bun:test";
import { fanCenter, hit, layout } from "../src/web/topbar";

const screen = (w: number, h: number) => {
  (globalThis as { innerWidth: number }).innerWidth = w;
  (globalThis as { innerHeight: number }).innerHeight = h;
};

describe("扇形メニューの並び（右端・縦中央の半円）", () => {
  test("中心は画面の右端・縦の中央。内側の輪＝Vault・Memos、外側の輪＝そのほか全部（Tasks は押すだけで開くので扇に入れない）。輪は重ならず、半円が180°を均等に分ける", () => {
    screen(412, 860);
    const c = fanCenter();
    expect(c.y).toBe(430);
    expect(c.x).toBeGreaterThan(412 - 60);
    expect(c.x).toBeLessThan(412);
    const p = layout(c.x, c.y);
    expect(p.slice(0, 2).map((x) => x.m.label)).toEqual(["Vault", "Memos"]);
    expect(p.slice(2).map((x) => x.m.label)).toEqual(["Agent", "Chat", "Habits", "Stats", "Report", "Settings"]);
    // 内側の輪の外縁＝外側の輪の内縁（間が空かない）
    expect(new Set(p.slice(0, 2).map((x) => x.r1))).toEqual(new Set([p[2].r0]));
    // 各輪は真下（90°）から真上（270°）までの半円を均等に分ける
    expect(p[0].a0).toBe(90);
    expect(p[1].a1).toBe(270);
    expect(p[2].a0).toBe(90);
    expect(p[7].a1).toBe(270);
    for (let i = 1; i < 2; i++) expect(p[i].a0).toBe(p[i - 1].a1);
    for (let i = 3; i < 8; i++) expect(p[i].a0).toBe(p[i - 1].a1);
    expect(p[0].a1 - p[0].a0).toBe(90);
    expect(p[2].a1 - p[2].a0).toBe(30);
    // アイコンを置く点は、画面の中に収まる（上にも下にも左にも）
    for (const x of p) {
      expect(x.x).toBeGreaterThan(0);
      expect(x.x).toBeLessThan(412);
      expect(x.y).toBeGreaterThan(0);
      expect(x.y).toBeLessThan(860);
    }
    // 外縁も、画面の左端・上端・下端に収まる
    const R = Math.max(...p.map((x) => x.r1));
    expect(c.x - R).toBeGreaterThanOrEqual(0);
    expect(c.y - R).toBeGreaterThanOrEqual(0);
    expect(c.y + R).toBeLessThanOrEqual(860);
  });
  test("画面が低いとき（横向きなど）は外縁を縮めて、上下にはみ出さない", () => {
    screen(800, 360);
    const c = fanCenter();
    const p = layout(c.x, c.y);
    const R = Math.max(...p.map((x) => x.r1));
    expect(c.y - R).toBeGreaterThanOrEqual(0);
    expect(c.y + R).toBeLessThanOrEqual(360);
    expect(p[0].r1).toBe(p[2].r0);
    expect(p[0].r0).toBeLessThan(p[0].r1);
  });
  test("左寄りの中心なら右向きの半円", () => {
    screen(412, 860);
    const p = layout(30, 430);
    expect(p.every((x) => x.x >= 30)).toBe(true);
  });
  test("指の位置から、どの扇かが穴なく決まる（中心の円の内側と、外側の外は無し）", () => {
    screen(412, 860);
    const { x: cx, y: cy } = fanCenter();
    const p = layout(cx, cy);
    p.forEach((x, i) => expect(hit(cx, cy, x.x, x.y)).toBe(i));
    expect(hit(cx, cy, cx, cy)).toBeNull(); // 中心
    expect(hit(cx, cy, cx - 400, cy + 10)).toBeNull(); // 遠すぎる
    expect(hit(cx, cy, cx + 5, cy + 100)).toBeNull(); // 中心の反対側（画面の外側）
    // 中心より上側も当たる
    expect(hit(cx, cy, cx - 100, cy - 100)).not.toBeNull();
    // 内側の輪と外側の輪の境目の両側は、それぞれの輪に当たる（下側・上側とも）
    const m = p[0].r1;
    const d = Math.PI / 4;
    for (const s of [1, -1]) {
      expect(hit(cx, cy, cx - (m - 1) * Math.cos(d), cy + s * (m - 1) * Math.sin(d))).toBeLessThan(2);
      expect(hit(cx, cy, cx - (m + 1) * Math.cos(d), cy + s * (m + 1) * Math.sin(d))).toBeGreaterThanOrEqual(2);
    }
  });
});
