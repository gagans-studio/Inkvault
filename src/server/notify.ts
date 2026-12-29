// 通知（APK の流れ）と、反応がないときの再通知。
import { cardPath } from "../shared/card-path";
import type { Card } from "../shared/types";
import type { Config } from "./config";
import type { NotifyFeed } from "./notify-feed";
import type { Store } from "./store";

const AGENT_LABEL = (cfg: Config, id: string) => cfg.nameOf(id);

/** 通知のボタンに出す選択肢: 自由入力が要らず、その場で返すものだけ（あとで・自分でやる・不要はアプリで開いて選ぶ） */
const quickOptions = (card: Card) => card.options.filter((o) => !o.needsText && o.tone !== "quiet" && o.id !== "later" && o.id !== "mine").slice(0, 2);

/** メール・SNS の新着か（元の種類） */
const SOURCE_LABEL: Record<string, string> = { mail: "メール", beeper: "Beeper" };

/**
 * 通知は「1タスク＝1本」。同じタスクの通知は key（apptask:<番号>）が同じで、あとから来たものが上書きする
 * （未読 → 返事 → 再通知が、通知欄に積み重ならない）。タスクが既読になる・判断されると消える
 */
export const taskKey = (taskId: number) => `apptask:${taskId}`;

/** APK に送る形。ボタンは選択肢の id（APK は Tailscale 越しに本人として返す） */
export function cardNotice(cfg: Config, card: Card, attempt: number) {
  const msg = SOURCE_LABEL[card.source ?? ""];
  const re = attempt > 1 ? "【再通知】" : "";
  // メール・SNS の新着: 見出しは「メール · 件名」、本文は届いた文。押すとそのタスクの返信欄が開く
  if (msg) {
    return {
      kind: "card" as const,
      topic: "message" as const,
      key: card.key,
      title: `${re}${msg} · ${card.title}`.slice(0, 120),
      message: (card.body || card.title).slice(0, 1000),
      priority: attempt > 1 ? 5 : 4,
      path: cardPath(card.key),
      actions: [{ label: "返信", path: cardPath(card.key) }],
    };
  }
  return {
    kind: "card" as const,
    topic: "card" as const,
    key: card.key,
    title: `${re}${AGENT_LABEL(cfg, card.agent)} · ${card.statusLabel}`,
    message: `${card.title}\n${card.body}`.slice(0, 1000),
    priority: attempt > 1 ? 5 : 4,
    path: cardPath(card.key),
    actions: quickOptions(card).map((o) => ({ label: o.label, option: o.id })),
  };
}

const clipText = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** エージェントの返事（画面で見ていないとき）。見出しは「エージェント · タスクの題」、本文は返事の頭 */
export function replyNotice(cfg: Config, t: { id: number; title: string }, agent: string, text: string) {
  return {
    kind: "card" as const,
    topic: "reply" as const,
    key: taskKey(t.id),
    title: `${AGENT_LABEL(cfg, agent)} · ${clipText(t.title, 60)}`,
    message: clipText(text, 400) || "返事が届きました",
    priority: 4,
    path: `#/todo/${t.id}`,
    actions: [{ label: "開く", path: `#/todo/${t.id}` }],
  };
}

/** 実行中（常駐）。通知欄に1本だけ出して、終わったら clear で消す。key は run:<番号> で、返事・未読の通知とは別 */
export const runKey = (taskId: number) => `run:${taskId}`;
export function runNotice(cfg: Config, t: { id: number; title: string }, agent: string) {
  return {
    kind: "system" as const,
    topic: "run" as const,
    key: runKey(t.id),
    title: `${AGENT_LABEL(cfg, agent)} が作業中`,
    message: clipText(t.title, 100),
    priority: 1,
    path: `#/todo/${t.id}`,
    actions: [],
  };
}

/** 承認待ち。いちばん優先（音・最大）。答えるのはタスクの chat の承認カード。key は approve:<依頼 ID> */
export const approvalKey = (requestId: string) => `approve:${requestId}`;
export function approvalNotice(cfg: Config, t: { id: number; title: string }, agent: string, requestId: string, what: string) {
  return {
    kind: "card" as const,
    topic: "approval" as const,
    key: approvalKey(requestId),
    title: `${AGENT_LABEL(cfg, agent)} · 承認待ち`,
    message: clipText(`${t.title}\n${what}`, 400),
    priority: 5,
    path: `#/todo/${t.id}`,
    actions: [{ label: "開いて答える", path: `#/todo/${t.id}` }],
  };
}

export class Notifier {
  constructor(
    private cfg: Config,
    private store: Store,
    /** アプリ自身の通知の流れ（APK） */
    private feed: NotifyFeed | null = null,
  ) {}

  /** 返事の通知（本文つき）が出たばかりのタスクは、同じ key の汎用の未読通知で上書きしない */
  private justReplied(key: string, now: number): boolean {
    const e = this.feed?.latest(key);
    return !!e && e.type === "notice" && e.topic === "reply" && now - e.at < 120_000;
  }

  /** 今出ているカードについて、初回通知・再通知を行う。定期的に呼ぶ。once に入っているカードは初回の通知だけ */
  async sweep(cards: Card[], now = Date.now(), once: Set<string> = new Set()) {
    // 判断された・無くなったカードの通知は、APK でも消す
    for (const key of this.store.pruneNotifications(new Set(cards.map((c) => c.key)))) this.feed?.clear(key, now);
    for (const card of cards) {
      try {
        const n = this.store.notification(card.key);
        if (!n) {
          if (!this.justReplied(card.key, now)) this.feed?.add(cardNotice(this.cfg, card, 1));
          this.store.saveNotification(card.key);
          continue;
        }
        if (n.seen_at || once.has(card.key)) continue;
        const due = n.last_sent + this.cfg.renotifyMin * 60_000;
        if (now < due) continue;
        if (n.attempts < this.cfg.renotifyMax) {
          this.feed?.add(cardNotice(this.cfg, card, n.attempts + 1));
          this.store.saveNotification(card.key);
        }
      } catch (e) {
        console.error("notify", card.key, e);
      }
    }
  }
}
