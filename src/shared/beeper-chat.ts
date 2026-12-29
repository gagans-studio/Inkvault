// chat カード（Beeper への返信）の、サーバーと画面で共通の型と、本文の整形。
// Beeper の本文は、ネットワークによって HTML のまま来る（<br>・<img alt=…>・<a>・&amp; など）。画面に出す前にここで平文にする。

export interface ReplyReaction {
  /** 絵文字。画像のスタンプなど文字で表せないものは空 */
  key: string;
  count: number;
  mine: boolean;
}

/** 添付（画像・動画・音声・ファイル）。中身は /api/apptasks/:id/media/:msgId/:idx で取る */
export interface ReplyAttachment {
  /** 発言の中での番号（取り出すときに使う） */
  idx: number;
  mime: string;
  name: string;
  bytes: number;
  width: number;
  height: number;
  sticker: boolean;
  gif: boolean;
}

export interface ReplyMessage {
  id: string;
  sender: string;
  /** オーナー自身が送ったもの */
  mine: boolean;
  /** 整形済みの平文 */
  text: string;
  /** ISO 8601 */
  at: string;
  /** TEXT・IMAGE・VIDEO・AUDIO・FILE・STICKER など。入退室などの通知は SYSTEM */
  type: string;
  /** 返信先（このやり取りの中にあるものだけ中身が入る） */
  replyTo: { id: string; sender: string; text: string } | null;
  reactions: ReplyReaction[];
  attachments: ReplyAttachment[];
}

export interface ReplyThread {
  title: string;
  /** LINE・Discord など */
  network: string;
  /** single（1対1）・group */
  kind: string;
  messages: ReplyMessage[];
}

/** 受け取った生の1通（コマンドの出力。古いコマンドは replyTo・reactions が無い） */
export interface RawMessage {
  id?: unknown;
  sender?: unknown;
  mine?: unknown;
  text?: unknown;
  at?: unknown;
  type?: unknown;
  replyTo?: unknown;
  reactions?: unknown;
  attachments?: unknown;
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

// 本文に出てくるタグだけを対象にする（「a<b and c>d」のような平文を壊さない）
const TAGS = "br|p|div|span|img|a|b|i|u|s|em|strong|del|strike|code|pre|blockquote|ul|ol|li|h[1-6]|font|sub|sup|hr|table|tr|td|th";
// 属性は name="値" の形だけ（「a<b and c>d」の「b and c」をタグと取り違えない）
const ATTRS = `(?:\\s+[\\w:-]+\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s>"']*))*\\s*\\/?`;
const attr = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(1).find((v) => v !== undefined);

/** HTML 混じりの本文を、画面に出せる平文にする */
export function plainText(raw: string): string {
  let s = raw.replace(/\r\n?/g, "\n");
  // Matrix の返信の引用（本文の前に付く入れ子）は、返信先として別に出すので落とす
  s = s.replace(/<mx-reply>[\s\S]*?<\/mx-reply>/gi, "");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/(?:p|div|li|h[1-6]|blockquote|tr)>/gi, "\n");
  s = s.replace(new RegExp(`<li${ATTRS}>`, "gi"), "・");
  // 画像（カスタム絵文字・スタンプ）は alt を残す。alt が無ければ落とす
  s = s.replace(new RegExp(`<img${ATTRS}>`, "gi"), (t) => decodeEntities(attr(t, "alt") ?? ""));
  // リンクは、文字と URL が違うときだけ両方残す
  s = s.replace(new RegExp(`<a(${ATTRS})>([\\s\\S]*?)<\\/a>`, "gi"), (_m, a: string, inner: string) => {
    const href = decodeEntities(attr(` ${a}`, "href") ?? "");
    const label = inner.replace(new RegExp(`</?(?:${TAGS})${ATTRS}>`, "gi"), "");
    const same = decodeEntities(label).trim() === href;
    return /^https?:\/\//i.test(href) && !same ? `${label} (${href})` : label;
  });
  s = s.replace(new RegExp(`</?(?:${TAGS})${ATTRS}>`, "gi"), "");
  s = decodeEntities(s);
  return s.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

const TYPE_LABEL: Record<string, string> = { IMAGE: "画像", VIDEO: "動画", AUDIO: "音声", VOICE: "音声", FILE: "ファイル", STICKER: "スタンプ", LOCATION: "位置情報", GIF: "GIF", CONTACT: "連絡先", POLL: "投票" };

/** 本文が無い種類の、画面に出す名前 */
export function typeLabel(type: string): string {
  return TYPE_LABEL[type] ?? (type && type !== "TEXT" && type !== "SYSTEM" ? type.toLowerCase() : "");
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

function attachmentsOf(v: unknown): ReplyAttachment[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((a): a is Record<string, unknown> => !!a && typeof a === "object" && Number.isInteger((a as { idx?: unknown }).idx) && (a as { idx: number }).idx >= 0 && (a as { idx: number }).idx < 1000)
    .map((a) => ({ idx: a.idx as number, mime: str(a.mime), name: str(a.name), bytes: num(a.bytes), width: num(a.width), height: num(a.height), sticker: a.sticker === true, gif: a.gif === true }));
}

/** 画面で出し方を決める種類 */
export function mediaKind(a: Pick<ReplyAttachment, "mime">): "image" | "video" | "audio" | "file" {
  const m = a.mime.toLowerCase();
  if (/^image\/(jpeg|png|gif|webp|avif)$/.test(m)) return "image";
  if (/^video\/(mp4|webm|quicktime)$/.test(m)) return "video";
  if (/^audio\/(mpeg|mp3|mp4|m4a|x-m4a|aac|ogg|opus|webm|wav|x-wav)$/.test(m)) return "audio";
  return "file";
}

/** コマンドの出力から、画面に出す形を作る */
export function toThread(raw: { title?: unknown; network?: unknown; kind?: unknown; messages?: unknown }): ReplyThread {
  const rows = (Array.isArray(raw.messages) ? raw.messages : []) as RawMessage[];
  const clean = rows
    .filter((m) => m && typeof m === "object" && str(m.type) !== "REACTION")
    .map((m) => {
      const type = str(m.type) || "SYSTEM";
      return { raw: m, id: str(m.id), sender: str(m.sender), mine: m.mine === true, text: plainText(str(m.text)), at: str(m.at), type };
    });
  const byId = new Map(clean.map((m) => [m.id, m]));
  const messages: ReplyMessage[] = clean.map((m) => {
    const to = str(m.raw.replyTo);
    const target = to ? byId.get(to) : undefined;
    const reactions = (Array.isArray(m.raw.reactions) ? m.raw.reactions : [])
      .filter((r): r is { key?: unknown; count?: unknown; mine?: unknown } => !!r && typeof r === "object")
      .map((r) => ({ key: str(r.key), count: typeof r.count === "number" && r.count > 0 ? Math.floor(r.count) : 1, mine: r.mine === true }));
    return {
      id: m.id,
      sender: m.sender,
      mine: m.mine,
      text: m.text,
      at: m.at,
      type: m.type,
      replyTo: to ? { id: to, sender: target?.sender ?? "", text: target ? (target.text || (typeLabel(target.type) ? `［${typeLabel(target.type)}］` : "")).slice(0, 80) : "" } : null,
      reactions,
      attachments: attachmentsOf(m.raw.attachments),
    };
  });
  return { title: str(raw.title), network: str(raw.network), kind: str(raw.kind), messages };
}
