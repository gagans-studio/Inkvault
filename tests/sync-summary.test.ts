import { describe, expect, test } from "bun:test";
import { summarizeSync, syncLine } from "../src/web/sync-summary";
import { buildEntries } from "../src/web/status-hub";

const idle = { pending: 0, syncing: false, offline: false, error: null };

describe("同期のまとめ（上のバー）", () => {
  test("全部空なら ok。「未同期 0 件」のような札は出さない", () => {
    const s = summarizeSync([{ label: "メモ", s: idle }, { label: "タスク", s: idle }]);
    expect(s).toMatchObject({ state: "ok", pending: 0, detail: "すべて同期済みです" });
    expect(syncLine(idle)).toBeNull();
  });

  test("通信の失敗は error、未同期があれば wait、オフラインは未同期があるときだけ wait", () => {
    expect(summarizeSync([{ label: "タスク", s: { ...idle, error: "HTTP 500", pending: 2 } }])).toMatchObject({ state: "error", pending: 2 });
    expect(summarizeSync([{ label: "メモ", s: { ...idle, pending: 1 } }])).toMatchObject({ state: "wait", detail: "メモ: 未同期 1 件" });
    expect(summarizeSync([{ label: "メモ", s: { ...idle, offline: true } }]).state).toBe("ok");
    expect(summarizeSync([{ label: "メモ", s: { ...idle, offline: true, pending: 3 } }])).toMatchObject({ state: "wait", detail: "メモ: オフライン · 未同期 3 件" });
  });

  test("複数の種類は1行ずつ並べ、error が一番強い。回している間は syncing", () => {
    const s = summarizeSync([
      { label: "メモ", s: { ...idle, pending: 1, syncing: true } },
      { label: "タスク", s: { ...idle, pending: 2, error: "HTTP 500" } },
      { label: "vault", s: idle },
    ]);
    expect(s.state).toBe("error");
    expect(s.syncing).toBe(true);
    expect(s.pending).toBe(3);
    expect(s.detail.split("\n")).toEqual(["メモ: 未同期 1 件", "タスク: 同期できない · 未同期 2 件（HTTP 500）"]);
  });

  test("上のバーには同期の項目が出て、問題があるときだけアイコンに出る（entries に入る）", () => {
    const ok = buildEntries(true, [], false, summarizeSync([{ label: "メモ", s: idle }]));
    expect(ok.map((e) => [e.id, e.state])).toEqual([["server", "ok"], ["sync", "ok"]]);
    const bad = buildEntries(true, [], false, summarizeSync([{ label: "メモ", s: { ...idle, error: "x" } }]));
    expect(bad.find((e) => e.id === "sync")).toMatchObject({ state: "error", icon: "sync" });
    // 渡さなければ従来どおり（同期の項目なし）
    expect(buildEntries(true, [], false).map((e) => e.id)).toEqual(["server"]);
  });
});
