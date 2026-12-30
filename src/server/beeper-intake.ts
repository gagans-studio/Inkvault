// Beeper の未読を、見回り（エージェント）を待たずにタスクにする。
// 決まった規則だけで動き、AI は使わない。選別もしない（相手が最後に話した未読のチャットは、全部タスクにする）。
// 返信案を考えるのは別の仕事（タスクができたあとにエージェントへ頼む）。ここは「タスクを作る」ところまで。
import { plainText } from "../shared/beeper-chat";
import type { AppSettings } from "./settings";
import { BeeperError, type UnreadChat } from "./beeper";
import type { TaskStore } from "./tasks";

/** 前回の取り込みの時刻（ms）。これより前に動いたチャットは見ない。初回は「いま」から始める（積もっている未読でタスクが溢れない） */
export const SINCE_KEY = "beeper_intake_since";
/** 前回との重なり（ms）。取りこぼしを避ける。同じ発言は元の ID が同じなので、二重にはならない */
const OVERLAP_MS = 2 * 60_000;
/** 1回に作るタスクの数。溢れたら次の回に回す（時刻は進めない） */
export const MAX_PER_POLL = 20;
const LIST_LIMIT = 50;

export interface IntakeResult {
  /** 新しく作った */
  created: number;
  /** 完了していた同じ件に、新しい発言が来て開き直した */
  reopened: number;
  /** すでにタスクがあった・自分が最後に話した・元の ID の形が合わない、など */
  skipped: number;
  /** 上限で見送った（次の回に作る） */
  deferred: number;
  /** 初回（基準の時刻を決めただけ） */
  started?: boolean;
  error?: string;
}

/** 題に出す発言の長さ（これを超えたら「…」で切る） */
const TITLE_TEXT_MAX = 30;

/** 未読のチャット1つを、タスクの題と本文にする */
export function describeChat(c: UnreadChat): { title: string; body: string } | null {
  const l = c.last;
  if (!l) return null;
  const who = c.title.trim() || "（名前なし）";
  let text = plainText(l.text);
  if (!text) text = l.attachments > 0 || (l.type && l.type !== "TEXT") ? `（${l.type === "TEXT" || !l.type ? "添付" : l.type}）` : "";
  // 題にも内容を出す: 「田中:そういえばだけど（LINE）」。グループは「旅行/Sora:集合は9時（LINE）」。長い文は切る
  const one = text.replace(/\s+/g, " ").trim();
  const speaker = c.kind === "group" && l.sender ? `${who}/${l.sender}` : who;
  const snippet = one.length > TITLE_TEXT_MAX ? `${one.slice(0, TITLE_TEXT_MAX)}…` : one;
  const title = `${snippet ? `${speaker}:${snippet}` : speaker}${c.network ? `（${c.network}）` : ""}`;
  const head = c.kind === "group" && l.sender ? `${l.sender}: ` : "";
  const more = c.unread > 1 ? `\n\n（未読 ${c.unread} 件）` : "";
  return { title, body: `${head}${text}`.slice(0, 1000) + more };
}

export class BeeperIntake {
  constructor(
    private beeper: { unread(limit?: number, since?: Date): Promise<UnreadChat[]> },
    private tasks: Pick<TaskStore, "upsert" | "hasOpenByKeyPrefix" | "hasOpenByChatRef">,
    private settings: Pick<AppSettings, "get" | "set">,
    private now: () => number = Date.now,
    private maxPerPoll = MAX_PER_POLL,
  ) {}

  async poll(): Promise<IntakeResult> {
    const start = this.now();
    const saved = Number(this.settings.get(SINCE_KEY));
    if (!Number.isFinite(saved) || saved <= 0) {
      this.settings.set(SINCE_KEY, String(start));
      return { created: 0, reopened: 0, skipped: 0, deferred: 0, started: true };
    }
    let chats: UnreadChat[];
    try {
      chats = await this.beeper.unread(LIST_LIMIT, new Date(saved - OVERLAP_MS));
    } catch (e) {
      // 読めなかった回は時刻を進めない（次の回が取り戻す）
      return { created: 0, reopened: 0, skipped: 0, deferred: 0, error: e instanceof BeeperError || e instanceof Error ? e.message : String(e) };
    }
    const r: IntakeResult = { created: 0, reopened: 0, skipped: 0, deferred: 0 };
    // 新しい順に作る（上限で溢れたとき、新しいものを先にする）
    chats.sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
    for (const c of chats) {
      const l = c.last;
      // 相手が最後に話した未読だけ。自分が最後なら、返すものが無い
      // 人の発言でないもの（ブリッジのボットの通知・公式アカウントの案内。type が NOTICE）と、ミュートしたチャットは作らない
      if (!l || l.mine || l.type === "NOTICE" || c.muted || c.unread < 1 || !/^\d{1,9}$/.test(c.chat) || !/^\d+$/.test(l.id)) {
        r.skipped++;
        continue;
      }
      // 返信欄が使えるキーの形は <チャット>:<発言> の数字だけ（beeperChatOf）。同じチャットに開いたタスクがあれば、続きは別にしない
      // あとから chat カードにそのチャットを付けたタスク（chat_ref）も同じ扱い
      if (this.tasks.hasOpenByKeyPrefix("beeper", c.chat) || this.tasks.hasOpenByChatRef(c.chat)) {
        r.skipped++;
        continue;
      }
      const d = describeChat(c);
      if (!d) {
        r.skipped++;
        continue;
      }
      if (r.created + r.reopened >= this.maxPerPoll) {
        r.deferred++;
        continue;
      }
      const at = Date.parse(l.at);
      const res = this.tasks.upsert({ source: "beeper", key: `${c.chat}:${l.id}`, title: d.title, body: d.body, kind: "reply", eventAt: Number.isFinite(at) ? at : null }, "beeper", start);
      if (res.action === "created") r.created++;
      else if (res.action === "reopened") r.reopened++;
      else r.skipped++;
    }
    // 見送りが残るあいだは時刻を進めない（次の回が続きを作る）
    if (r.deferred === 0) this.settings.set(SINCE_KEY, String(start));
    return r;
  }
}
