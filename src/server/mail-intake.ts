// メールの未読を、見回り（エージェント）を待たずにタスクにする（Beeper の取り込み beeper-intake.ts と同じ形）。
// 決まった規則だけで動き、AI は使わない。選別もしない（受信箱の未読は全部タスクにする）。
// 返信案を考えるのは別の仕事（タスクができたあとにエージェントへ頼む）。ここは「タスクを作る」ところまで。
import type { AppSettings } from "./settings";
import { MailError, type UnreadMail } from "./mail";
import type { TaskStore } from "./tasks";

/** アカウントごとの、前回の取り込みの時刻（ms）。初回は「いま」から始める（積もっている未読でタスクが溢れない） */
export const sinceKey = (account: string) => `mail_intake_since_${account}`;
const OVERLAP_MS = 2 * 60_000;
export const MAX_PER_POLL = 20;
const LIST_LIMIT = 50;

export interface MailIntakeResult {
  created: number;
  /** 常に 0（メールは開き直さない。Beeper の結果と形を揃えてある） */
  reopened: number;
  skipped: number;
  deferred: number;
  /** 初回（基準の時刻を決めただけ）のアカウント */
  started: string[];
  errors: string[];
}

export function describeMail(m: UnreadMail): { title: string; body: string } {
  const who = m.fromName.trim() || m.from.trim() || "（差出人なし）";
  const subject = m.subject.trim() || "（件名なし）";
  return { title: `${subject}（${who}）`.slice(0, 200), body: `${who}${m.from && m.fromName ? ` <${m.from}>` : ""}\n${subject}`.slice(0, 1000) };
}

export class MailIntake {
  constructor(
    private mail: { unread(account: string, limit?: number, since?: Date): Promise<UnreadMail[]> },
    private accounts: string[],
    private tasks: Pick<TaskStore, "upsert" | "bySource" | "hasOpenByChatRef">,
    private settings: Pick<AppSettings, "get" | "set">,
    private now: () => number = Date.now,
    private maxPerPoll = MAX_PER_POLL,
  ) {}

  async poll(): Promise<MailIntakeResult> {
    const start = this.now();
    const r: MailIntakeResult = { created: 0, reopened: 0, skipped: 0, deferred: 0, started: [], errors: [] };
    for (const account of this.accounts) {
      const saved = Number(this.settings.get(sinceKey(account)));
      if (!Number.isFinite(saved) || saved <= 0) {
        this.settings.set(sinceKey(account), String(start));
        r.started.push(account);
        continue;
      }
      let mails: UnreadMail[];
      try {
        mails = await this.mail.unread(account, LIST_LIMIT, new Date(saved - OVERLAP_MS));
      } catch (e) {
        // 読めなかった回は時刻を進めない（次の回が取り戻す）
        r.errors.push(`${account}: ${e instanceof MailError || e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      let deferred = 0;
      // 新しい順（上限で溢れたとき、新しいものを先にする）
      mails.sort((a, b) => b.date.localeCompare(a.date));
      for (const m of mails) {
        if (!/^\d{1,12}$/.test(m.id) || m.flags.some((f) => f.toLowerCase() === "seen")) {
          r.skipped++;
          continue;
        }
        // 同じメールのタスクがすでにあれば作らない（終わったものも。メールは未読のまま残るので、開き直さない）。あとから chat カードに付けたものも同じ扱い
        if (this.tasks.bySource("mail", `${account}:${m.id}`) || this.tasks.hasOpenByChatRef(`mail:${account}:${m.id}`)) {
          r.skipped++;
          continue;
        }
        if (r.created + r.reopened >= this.maxPerPoll) {
          deferred++;
          continue;
        }
        const d = describeMail(m);
        const at = Date.parse(m.date);
        const res = this.tasks.upsert({ source: "mail", key: `${account}:${m.id}`, title: d.title, body: d.body, kind: "reply", eventAt: Number.isFinite(at) ? at : null }, "mail", start);
        if (res.action === "created") r.created++;
        else r.skipped++;
      }
      r.deferred += deferred;
      // 見送りが残るあいだは、そのアカウントの時刻を進めない
      if (deferred === 0) this.settings.set(sinceKey(account), String(start));
    }
    return r;
  }
}
