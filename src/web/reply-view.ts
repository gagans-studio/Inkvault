// chat カードの表示の組み立て（日付の区切り・連投のまとめ・リンク）。画面の部品から切り離して試せるように。
import type { ReplyMessage } from "../shared/beeper-chat";

const WEEK = ["日", "月", "火", "水", "木", "金", "土"];

/** 時刻の短い表示（時:分） */
export function hm(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 時刻の短い表示（今日なら時刻、それ以外は月/日 時刻） */
export function shortTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toDateString() === now.toDateString() ? hm(iso) : `${d.getMonth() + 1}/${d.getDate()} ${hm(iso)}`;
}

/** 日付の区切りの見出し（今日・昨日・12月28日(月)。去年以前は年も） */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff === 0) return "今日";
  if (diff === 1) return "昨日";
  const md = `${d.getMonth() + 1}月${d.getDate()}日(${WEEK[d.getDay()]})`;
  return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}年${md}`;
}

/** 差出人「名前 <アドレス>」を、名前とアドレスに分ける（名前が無ければアドレスだけ） */
export function parseAddress(raw: string): { name: string; addr: string } {
  const s = raw.trim();
  const m = s.match(/^(.*?)\s*<([^<>]+)>\s*$/);
  if (m) return { name: m[1].replace(/^["']|["']$/g, "").trim(), addr: m[2].trim() };
  return /@/.test(s) ? { name: "", addr: s } : { name: s, addr: "" };
}

/** 差出人の頭文字（丸いアイコン用） */
export function initialOf(raw: string): string {
  const { name, addr } = parseAddress(raw);
  const c = [...(name || addr || "?")][0] ?? "?";
  return c.toUpperCase();
}

/** メールの日時（2026年12月30日(水) 15:27） */
export function mailDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日(${WEEK[d.getDay()]}) ${hm(iso)}`;
}

export type Piece = { kind: "text" | "url"; value: string };

/** 本文を、文字とリンク（http・https だけ）に分ける。文末の句読点・閉じ括弧はリンクに含めない */
export function pieces(text: string): Piece[] {
  const out: Piece[] = [];
  let last = 0;
  for (const m of text.matchAll(/https?:\/\/[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+/g)) {
    const url = m[0].replace(/[.,;:!?)\]}、。，．）」』】!?]+$/u, "");
    if (!url || url.length <= "https://".length) continue;
    const at = m.index ?? 0;
    if (at > last) out.push({ kind: "text", value: text.slice(last, at) });
    out.push({ kind: "url", value: url });
    last = at + url.length;
  }
  if (last < text.length) out.push({ kind: "text", value: text.slice(last) });
  return out;
}

export type Row =
  | { kind: "day"; key: string; label: string }
  | { kind: "system"; key: string; text: string }
  | { kind: "msg"; key: string; m: ReplyMessage; showName: boolean; showTime: boolean; tightTop: boolean };

const GAP_MS = 5 * 60_000;

/** やり取りを、画面に並べる行にする。同じ人の続けての発言（5分以内）は、名前と時刻をまとめる */
export function buildRows(messages: ReplyMessage[], group: boolean, now = new Date()): Row[] {
  const rows: Row[] = [];
  let prev: ReplyMessage | null = null;
  let prevDay = "";
  const near = (a: ReplyMessage, b: ReplyMessage) => a.sender === b.sender && a.mine === b.mine && Math.abs(Date.parse(b.at) - Date.parse(a.at)) <= GAP_MS;
  messages.forEach((m, i) => {
    const day = Number.isNaN(Date.parse(m.at)) ? "" : new Date(m.at).toDateString();
    if (day && day !== prevDay) {
      rows.push({ kind: "day", key: `d${day}`, label: dayLabel(m.at, now) });
      prevDay = day;
      prev = null;
    }
    if (m.type === "SYSTEM") {
      rows.push({ kind: "system", key: m.id || `s${i}`, text: m.text });
      prev = null;
      return;
    }
    const joined = prev !== null && near(prev, m);
    const next = messages[i + 1];
    const continues = !!next && next.type !== "SYSTEM" && near(m, next) && (!day || new Date(next.at).toDateString() === day);
    rows.push({ kind: "msg", key: m.id || `m${i}`, m, showName: group && !m.mine && !joined, showTime: !continues, tightTop: joined });
    prev = m;
  });
  return rows;
}

/** よく使うリアクション（押すとすぐ付く）。それ以外は付けた先の絵文字を押して外す／重ねる */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

/** 押したリアクションを、読み直す前の表示に先に当てる（付ける: 自分の分を足す／外す: 自分の分を引く。0 になれば消す）。元は変えない */
export function applyReaction(messages: ReplyMessage[], msgId: string, emoji: string, on: boolean): ReplyMessage[] {
  return messages.map((m) => {
    if (m.id !== msgId) return m;
    const has = m.reactions.find((r) => r.key === emoji);
    if (on) {
      if (has?.mine) return m;
      return { ...m, reactions: has ? m.reactions.map((r) => (r === has ? { ...r, count: r.count + 1, mine: true } : r)) : [...m.reactions, { key: emoji, count: 1, mine: true }] };
    }
    if (!has?.mine) return m;
    return { ...m, reactions: m.reactions.flatMap((r) => (r !== has ? [r] : r.count > 1 ? [{ ...r, count: r.count - 1, mine: false }] : [])) };
  });
}
