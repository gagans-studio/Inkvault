// タスクの chat カード（返信欄）の宛先。tasks.chat_ref に入れる文字列の形と、その読み方。
// source / source_key（元の出所）とは別に持つので、元が app のタスクにも、あとから Beeper のチャットやメールを付けられる。
// 形:
//   Beeper … `beeper:<チャット ID>` か `beeper:<チャット ID>:<メッセージ ID>`（`beeper:` 無しの `120` / `120:24379` も受ける）
//   メール … `mail:<アカウント名>:<メールの番号>`（`mail:` 無しの `personal:11045` も受ける）
// 返信先を推測しない: 上の形に合わないものは null（付けられない）。

export type ChatTarget = { kind: "beeper"; chat: string } | { kind: "mail"; account: string; id: string };

const BEEPER_RE = /^(?:beeper:)?(\d{1,9})(?::(\d{1,20}))?$/;
const MAIL_RE = /^(?:mail:)?([a-z][a-z0-9_-]{0,31}):(\d{1,12})$/;

export function parseChatRef(ref: string | null | undefined): ChatTarget | null {
  const s = (ref ?? "").trim();
  if (!s) return null;
  const b = BEEPER_RE.exec(s);
  if (b) return { kind: "beeper", chat: b[1] };
  const m = MAIL_RE.exec(s);
  if (m) return { kind: "mail", account: m[1], id: m[2] };
  return null;
}

/** 保存する形に揃える（`beeper:` / `mail:` を必ず付ける）。形が合わなければ null */
export function normalizeChatRef(ref: string | null | undefined): string | null {
  const s = (ref ?? "").trim();
  const b = BEEPER_RE.exec(s);
  if (b) return b[2] ? `beeper:${b[1]}:${b[2]}` : `beeper:${b[1]}`;
  const m = MAIL_RE.exec(s);
  if (m) return `mail:${m[1]}:${m[2]}`;
  return null;
}

/** 画面に出す短い呼び名 */
export function chatRefLabel(ref: string | null | undefined): string {
  const t = parseChatRef(ref);
  if (!t) return "なし";
  return t.kind === "beeper" ? `Beeper チャット ${t.chat}` : `メール ${t.account}:${t.id}`;
}

export type ChatChannel = "beeper" | "mail";
interface Threaded {
  source: string;
  sourceKey?: string | null;
  chatRef?: string | null;
  title?: string;
}

/** どの媒体の連絡か。返信先（chatRef）が先、無ければ元（source）。連絡でなければ null */
export function channelOf(t: Threaded): ChatChannel | null {
  const ref = parseChatRef(t.chatRef);
  if (ref) return ref.kind;
  return t.source === "beeper" || t.source === "mail" ? t.source : null;
}

/** Beeper のタスクの題の終わりの（ネットワーク名）。無ければ null（例: 「田中:こんにちは（Instagram）」→ Instagram） */
export function beeperNetwork(title: string | null | undefined): string | null {
  const m = /（([^（）]{1,30})）\s*$/.exec((title ?? "").trim());
  return m ? m[1].trim() : null;
}

/** メールのアカウント名。返信先（mail:<アカウント>:<番号>）が先、無ければ元の source_key（<アカウント>:<番号>）。メールでなければ null */
export function mailAccountOf(t: Threaded): string | null {
  const ref = parseChatRef(t.chatRef);
  if (ref) return ref.kind === "mail" ? ref.account : null;
  if (t.source !== "mail") return null;
  const m = /^([a-z][a-z0-9_-]{0,31}):/.exec(t.sourceKey ?? "");
  return m ? m[1] : null;
}
