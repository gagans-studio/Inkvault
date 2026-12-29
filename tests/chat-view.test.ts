import { describe, expect, test } from "bun:test";
import { plainText, toThread, typeLabel } from "../src/shared/beeper-chat";
import { buildRows, dayLabel, hm, pieces } from "../src/web/reply-view";

describe("本文の整形（HTML 混じりの平文化）", () => {
  test("<br> は改行、<img> は alt の文字（カスタム絵文字）、本物の Beeper の出力の形", () => {
    const raw =
      'もちろん鳥取<img data-mx-emoticon="" src="mxc://local.beeper.com/x" alt="(hurrah)" title="(hurrah)" height="32"><br>31と3日以外は仕事やな<img data-mx-emoticon="" src="mxc://y" alt="(仕事)" height="32">';
    expect(plainText(raw)).toBe("もちろん鳥取(hurrah)\n31と3日以外は仕事やな(仕事)");
  });
  test("<br><br> は空行。3つ以上の改行は2つに", () => {
    expect(plainText("a<br><br>b<br><br><br><br>c")).toBe("a\n\nb\n\nc");
    expect(plainText("<br>前後の改行は落とす<br>")).toBe("前後の改行は落とす");
  });
  test("<p> は段落、<a> は文字と URL が同じなら1つだけ、違えば両方", () => {
    expect(plainText("<p>一つ目</p><p>二つ目</p>")).toBe("一つ目\n二つ目");
    expect(plainText('<a href="https://ex.com/a?x=1&amp;y=2">https://ex.com/a?x=1&amp;y=2</a>')).toBe("https://ex.com/a?x=1&y=2");
    expect(plainText('<a href="https://ex.com/">ここ</a>')).toBe("ここ (https://ex.com/)");
    expect(plainText('<a href="javascript:alert(1)">押す</a>')).toBe("押す");
  });
  test("エンティティを戻す。タグでない < > は壊さない。打たれた「&lt;br&gt;」は文字のまま", () => {
    expect(plainText("a &amp; b &lt; c &#39;d&#39; &#x1F600; &nbsp;e")).toBe("a & b < c 'd' 😀  e");
    expect(plainText("1 < 2 and 3 > 2、a<b and c>d")).toBe("1 < 2 and 3 > 2、a<b and c>d");
    expect(plainText("&lt;br&gt; と打った")).toBe("<br> と打った");
    expect(plainText("&#99999999; &bogus;")).toBe("&#99999999; &bogus;");
  });
  test("Matrix の返信の引用ブロックと、そのほかのタグは落とす", () => {
    expect(plainText("<mx-reply><blockquote>引用</blockquote></mx-reply>本文<b>太字</b><script>x</script>")).toBe("本文太字<script>x</script>");
  });
  test("種類の名前", () => {
    expect(typeLabel("IMAGE")).toBe("画像");
    expect(typeLabel("TEXT")).toBe("");
    expect(typeLabel("SYSTEM")).toBe("");
    expect(typeLabel("ODD")).toBe("odd");
  });
});

describe("やり取りの組み立て", () => {
  const raw = (o: object) => ({ id: "1", sender: "A", mine: false, text: "", at: "2026-12-29T01:00:00Z", type: "TEXT", ...o });
  test("REACTION の行は出さず、反応は付いた先に。種類の無い通知は SYSTEM。画像の本文は空", () => {
    const t = toThread({
      title: "R.Sasaki",
      network: "LINE",
      kind: "single",
      messages: [
        raw({ id: "1", text: "ありがとう<br>！", reactions: [{ key: "👍", count: 2, mine: true }, { key: "", count: 1, mine: false }] }),
        raw({ id: "2", type: "REACTION" }),
        raw({ id: "3", type: "", text: "Tamami joined the chat" }),
        raw({ id: "4", type: "IMAGE", text: "" }),
      ],
    });
    expect(t).toMatchObject({ title: "R.Sasaki", network: "LINE", kind: "single" });
    expect(t.messages.map((m) => [m.id, m.type])).toEqual([["1", "TEXT"], ["3", "SYSTEM"], ["4", "IMAGE"]]);
    expect(t.messages[0].text).toBe("ありがとう\n！");
    expect(t.messages[0].reactions).toEqual([{ key: "👍", count: 2, mine: true }, { key: "", count: 1, mine: false }]);
  });
  test("返信先: 中にあれば相手と本文の抜粋、無ければ空。古いコマンドの出力（reactions なし）でも落ちない", () => {
    const t = toThread({ messages: [raw({ id: "1", sender: "B", text: "元の発言" }), raw({ id: "2", replyTo: "1" }), raw({ id: "3", replyTo: "99" }), raw({ id: "4", replyTo: "x", reactions: "bad" })] });
    expect(t.messages[1].replyTo).toEqual({ id: "1", sender: "B", text: "元の発言" });
    expect(t.messages[2].replyTo).toEqual({ id: "99", sender: "", text: "" });
    expect(t.messages[3].reactions).toEqual([]);
    expect(toThread({}).messages).toEqual([]);
  });
});

describe("表示の行", () => {
  const now = new Date(2026, 11, 29, 12, 0);
  const at = (d: number, h: number, mi: number) => new Date(2026, 11, d, h, mi).toISOString();
  const m = (id: string, o: object) => ({ id, sender: "A", mine: false, text: id, at: at(29, 9, 0), type: "TEXT", replyTo: null, reactions: [], attachments: [], ...o });
  test("日付の見出し。今日・昨日・それ以前・去年", () => {
    expect(dayLabel(at(29, 1, 0), now)).toBe("今日");
    expect(dayLabel(at(28, 23, 0), now)).toBe("昨日");
    expect(dayLabel(at(25, 4, 0), now)).toBe("12月25日(金)");
    expect(dayLabel(new Date(2025, 11, 31).toISOString(), now)).toBe("2025年12月31日(水)");
    expect(dayLabel("x", now)).toBe("");
    expect(hm(at(29, 9, 5))).toBe("9:05");
  });
  test("日をまたぐと見出しが入る。5分以内の同じ人の連投は、名前と時刻をまとめる", () => {
    const rows = buildRows([m("1", { at: at(28, 23, 0) }), m("2", { at: at(29, 9, 0) }), m("3", { at: at(29, 9, 2) }), m("4", { at: at(29, 9, 30) }), m("5", { at: at(29, 9, 31), mine: true })], true, now);
    expect(rows.map((r) => r.kind)).toEqual(["day", "msg", "day", "msg", "msg", "msg", "msg"]);
    const msgs = rows.filter((r) => r.kind === "msg") as Extract<(typeof rows)[number], { kind: "msg" }>[];
    expect(msgs.map((r) => [r.m.id, r.showName, r.showTime, r.tightTop])).toEqual([
      ["1", true, true, false],
      ["2", true, false, false],
      ["3", false, true, true],
      ["4", true, true, false],
      ["5", false, true, false], // 自分の発言に名前は出さない
    ]);
  });
  test("1対1では名前を出さない。通知（SYSTEM）は連投の区切り", () => {
    const rows = buildRows([m("1", {}), m("2", { type: "SYSTEM" }), m("3", { at: at(29, 9, 1) })], false, now);
    expect(rows.map((r) => r.kind)).toEqual(["day", "msg", "system", "msg"]);
    expect((rows[1] as { showName: boolean }).showName).toBe(false);
    expect((rows[3] as { tightTop: boolean }).tightTop).toBe(false);
  });
});

describe("リンクの切り出し", () => {
  test("http(s) だけ。文末の句読点・閉じ括弧は含めない", () => {
    expect(pieces("見て https://ex.com/a?b=1。ね")).toEqual([{ kind: "text", value: "見て " }, { kind: "url", value: "https://ex.com/a?b=1" }, { kind: "text", value: "。ね" }]);
    expect(pieces("(https://ex.com/x)")).toEqual([{ kind: "text", value: "(" }, { kind: "url", value: "https://ex.com/x" }, { kind: "text", value: ")" }]);
    expect(pieces("javascript:alert(1) ftp://x.com")).toEqual([{ kind: "text", value: "javascript:alert(1) ftp://x.com" }]);
    expect(pieces("https://")).toEqual([{ kind: "text", value: "https://" }]);
    expect(pieces("")).toEqual([]);
  });
});

import { mediaKind } from "../src/shared/beeper-chat";

describe("添付", () => {
  test("コマンドの出力から、画面に出す添付を取り出す（形が違うものは捨てる）", () => {
    const a = { idx: 0, mime: "image/jpeg", name: "a.jpg", bytes: 10, width: 30, height: 20, sticker: true, gif: false };
    const t = toThread({ messages: [{ id: "1", type: "IMAGE", at: "2026-12-29T01:00:00Z", attachments: [a, { idx: -1 }, { idx: "x" }, null, { idx: 2, mime: 5 }] }, { id: "2", attachments: "bad" }] });
    expect(t.messages[0].attachments).toEqual([a, { idx: 2, mime: "", name: "", bytes: 0, width: 0, height: 0, sticker: false, gif: false }]);
    expect(t.messages[1].attachments).toEqual([]);
  });
  test("出し方の種類。SVG・HTML・PDF などは画面に直接出さずファイル", () => {
    expect(mediaKind({ mime: "image/jpeg" })).toBe("image");
    expect(mediaKind({ mime: "IMAGE/PNG" })).toBe("image");
    expect(mediaKind({ mime: "video/mp4" })).toBe("video");
    expect(mediaKind({ mime: "audio/mpeg" })).toBe("audio");
    for (const m of ["image/svg+xml", "text/html", "application/pdf", "", "image/heic"]) expect(mediaKind({ mime: m })).toBe("file");
  });
});
