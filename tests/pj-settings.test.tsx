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
