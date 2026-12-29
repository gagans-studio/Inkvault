// 添付を画面に返すときの安全の決め方。Beeper の言う種類は信じず、中身の先頭（マジックナンバー）で決める。
// 画面に直接出してよい種類（画像・動画・音声）だけ inline。それ以外（SVG・HTML・PDF・書類など）は、ダウンロードとして返す。

const ascii = (b: Uint8Array, at: number, s: string) => s.length + at <= b.length && [...s].every((ch, i) => b[at + i] === ch.charCodeAt(0));

/** 中身から、安全に画面へ出せる種類を決める。分からなければ null */
export function sniff(b: Uint8Array): string | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && ascii(b, 1, "PNG\r\n")) return "image/png";
  if (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a")) return "image/gif";
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) return "image/webp";
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WAVE")) return "audio/wav";
  if (ascii(b, 4, "ftyp")) {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
    if (brand === "avif" || brand === "avis") return "image/avif";
    if (/^(heic|heix|mif1|msf1|hevc)/.test(brand)) return null; // ブラウザで出せないことが多い
    if (brand === "qt  ") return "video/quicktime";
    if (brand === "M4A " || brand === "M4B ") return "audio/mp4";
    return "video/mp4";
  }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "video/webm";
  if (ascii(b, 0, "OggS")) return "audio/ogg";
  if (ascii(b, 0, "ID3") || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return "audio/mpeg";
  return null;
}

/** ヘッダーに入れてよいファイル名（制御文字・引用符・パスを落とす） */
export function safeName(name: string): string {
  const n = name.replace(/[\u0000-\u001f\u007f"\\/]/g, "_").replace(/^\.+/, "").trim().slice(0, 120);
  return n || "file";
}

export function safeMedia(data: Uint8Array, _claimed: string, name: string): { mime: string; disposition: string } {
  const mime = sniff(data);
  const n = safeName(name);
  const disp = (kind: string) => `${kind}; filename="${n.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(n)}`;
  return mime ? { mime, disposition: disp("inline") } : { mime: "application/octet-stream", disposition: disp("attachment") };
}

/** Range: bytes=a-b（動画・音声の再生に必要）。1つの範囲だけ。範囲外は "bad"、指定なしは null */
export function parseRange(h: string | undefined, total: number): { start: number; end: number } | "bad" | null {
  if (!h) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim());
  if (!m || (m[1] === "" && m[2] === "")) return h.startsWith("bytes=") ? "bad" : null;
  let start: number;
  let end: number;
  if (m[1] === "") {
    const n = Number(m[2]);
    if (n === 0) return "bad";
    start = Math.max(0, total - n);
    end = total - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? total - 1 : Math.min(Number(m[2]), total - 1);
  }
  return start > end || start >= total ? "bad" : { start, end };
}
