import { describe, expect, test } from "bun:test";
import { downloadName } from "../src/web/photo-menu";

describe("ダウンロードのファイル名", () => {
  test("拡張子が無ければ種類から付ける。危ない文字は落とす", () => {
    expect(downloadName("IMG_0001", "image/jpeg")).toBe("IMG_0001.jpg");
    expect(downloadName("旅 1.png", "image/png")).toBe("旅 1.png");
    expect(downloadName("a/b\\c:d", "image/webp")).toBe("a_b_c_d.webp");
    expect(downloadName("", "image/gif")).toBe("photo.gif");
    expect(downloadName("x", "application/octet-stream")).toBe("x.jpg");
  });
});
