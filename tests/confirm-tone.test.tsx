import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfirmDelete } from "../src/web/sheet";

const html = (tone?: "danger" | "approve", label = "実行") => renderToStaticMarkup(<ConfirmDelete text="確認" label={label} tone={tone} busy={false} onCancel={() => {}} onConfirm={() => {}} />);

describe("確認ボタンの色", () => {
  test("既定（削除・外す）はオレンジのまま", () => {
    expect(html()).toContain("bg-[#c2410c]");
    expect(html()).not.toContain("bg-approve");
  });
  test("approve は承認系と同じネオンの黄に黒文字（暗号化する）", () => {
    const h = html("approve", "暗号化する");
    expect(h).toContain("bg-approve text-on-approve");
    expect(h).not.toContain("c2410c");
  });
});
