import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PageHead } from "../src/web/pagehead";
import { PjSettings } from "../src/web/Projects";
import { MENU } from "../src/web/ui";

describe("プロジェクトの一覧画面の廃止", () => {
  test("メニューに Projects が無い", () => {
    expect(MENU.some((m) => m.href === "#/pj" || m.label === "Projects")).toBe(false);
  });

  test("歯車は「プロジェクトとタグの設定」（#/pj/settings）へ", () => {
    const html = renderToStaticMarkup(<PageHead title="タスク" onPlus={() => {}} plusLabel="タスクを追加" settings />);
    expect(html).toContain('href="#/pj/settings"');
    expect(html).toContain("プロジェクトとタグの設定");
  });

  test("設定の右上に、新しいプロジェクトを作る＋がある（作成の入口は設定だけ）", () => {
    (globalThis as { sessionStorage?: unknown }).sessionStorage = { getItem: () => null, setItem: () => {} };
    const html = renderToStaticMarkup(<PjSettings />);
    expect(html).toContain('aria-label="新しいプロジェクト"');
    // ＋を押すまで入力欄は出ない
    expect(html).not.toContain("新しいプロジェクトの名前");
  });
});

describe("タスク画面の上のバー", () => {
  test("歯車はタスクの画面（一覧・詳細）でだけ上のバーに出す。メモ・vault は見出しの列の歯車のまま", async () => {
    const { isTasksScreen } = await import("../src/web/pagehead");
    for (const h of ["", "#/", "#/?project=A", "#/?s=done", "#/todo/12", "#/todo/12?project=A"]) expect(isTasksScreen(h)).toBe(true);
    for (const h of ["#/memos", "#/memo/3", "#/vault", "#/search", "#/calendar", "#/pj/settings"]) expect(isTasksScreen(h)).toBe(false);
  });

  test("歯車の部品は同じ行き先・同じ名前（上のバーでも見出しでも）", async () => {
    const { SettingsGear } = await import("../src/web/pagehead");
    const html = renderToStaticMarkup(<SettingsGear size={40} />);
    expect(html).toContain('href="#/pj/settings"');
    expect(html).toContain("プロジェクトとタグの設定");
  });
});
