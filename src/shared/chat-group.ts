// Chat 画面の一覧で、同じ相手（Beeper のチャット）からの連絡を1行にまとめる。
// 表示だけの束ね方。タスク（DB）はそのまま。メールは1通ごとのまま（束ねない）。
import { parseChatRef } from "./chat-ref";
import type { AppTask } from "./types";

export interface ChatGroup {
  /** 束の鍵。Beeper は `beeper:<チャット ID>`、そうでなければ `task:<id>` */
  key: string;
  /** 新しい順（先頭が最新） */
  tasks: AppTask[];
  /** 返信欄に出すタスク。未完了の最新があればそれ、無ければ最新 */
  open: AppTask;
  /** 一覧に出す名前（グループなら「/」の前＝グループ名） */
  name: string;
  /** 最新の発言の頭（グループなら「送り手: 発言」） */
  preview: string;
  network: string | null;
  at: number;
  /** 未完了が1つも無いとき true */
  done: boolean;
  /** 未完了のタスクの数 */
  openCount: number;
  unread: boolean;
  needsReply: boolean;
}

const stamp = (t: AppTask) => t.eventAt ?? t.arrivedAt;

/** Beeper のチャット ID。返信先（chatRef）が先、無ければ元（source=beeper の sourceKey）。読めなければ null */
export function beeperChatIdOf(t: Pick<AppTask, "source" | "sourceKey" | "chatRef">): string | null {
  const ref = parseChatRef(t.chatRef);
  if (ref) return ref.kind === "beeper" ? ref.chat : null;
  if (t.source !== "beeper") return null;
  const k = parseChatRef(t.sourceKey);
  return k && k.kind === "beeper" ? k.chat : null;
}

/** 題「相手:発言の頭（ネットワーク）」を 名前・発言・ネットワークに分ける。グループは「グループ名/送り手:発言」 */
export function splitBeeperTitle(title: string): { name: string; preview: string; network: string | null } {
  let s = title.trim();
  let network: string | null = null;
  const m = /（([^（）]{1,30})）\s*$/.exec(s);
  if (m) {
    network = m[1].trim();
    s = s.slice(0, m.index).trim();
  }
  const i = s.indexOf(":");
  if (i < 0) return { name: s, preview: "", network };
  const who = s.slice(0, i).trim();
  const text = s.slice(i + 1).trim();
  const j = who.indexOf("/");
  if (j < 0) return { name: who, preview: text, network };
  const sender = who.slice(j + 1).trim();
  return { name: who.slice(0, j).trim() || who, preview: sender ? `${sender}: ${text}` : text, network };
}

/** 新しい順に並んだタスクを、同じ Beeper チャットごとに束ねる（束の順は最新の発言の順） */
export function groupChatThreads(tasks: AppTask[], channel: "beeper" | "mail"): ChatGroup[] {
  const sorted = [...tasks].sort((a, b) => stamp(b) - stamp(a) || b.id - a.id);
  const order: string[] = [];
  const by = new Map<string, AppTask[]>();
  for (const t of sorted) {
    const chat = channel === "beeper" ? beeperChatIdOf(t) : null;
    const key = chat ? `beeper:${chat}` : `task:${t.id}`;
    const list = by.get(key);
    if (list) list.push(t);
    else {
      by.set(key, [t]);
      order.push(key);
    }
  }
  return order.map((key) => {
    const list = by.get(key)!;
    const latest = list[0];
    const open = list.filter((t) => t.status !== "done");
    const sp = channel === "beeper" ? splitBeeperTitle(latest.title) : { name: latest.title, preview: "", network: null };
    return {
      key,
      tasks: list,
      open: open[0] ?? latest,
      name: sp.name,
      preview: sp.preview,
      network: sp.network,
      at: stamp(latest),
      done: open.length === 0,
      openCount: open.length,
      unread: open.some((t) => t.unread),
      needsReply: open.some((t) => t.needsReply),
    };
  });
}
