// タスクから、ホームの受信箱（Inbox）のカードを組み立てる（純粋関数）。
import type { AgentProfile, Card, CardOption, InboxKind, SnoozeKind } from "../shared/types";
import { findProfile, staleHours } from "../shared/types";
import type { Task } from "./tasks";
import { config } from "./config";
import { tzOffsetMs } from "../shared/time";
import { MAX_CHOICES, choiceId } from "../shared/choices";

// ボタンの言葉: 押すとタスクがどの状態に移るかで揃える。状態は Inbox・Todo・Done の3つ（旧 AI-Driven は今は使わない）。
// hint は「→ 移る先。起きること」の形
const LATER: CardOption = { id: "later", label: "あとで", tone: "quiet", hint: "Inbox のまま、しばらく伏せる" };
const DISMISS: CardOption = { id: "dismiss", label: "不要", tone: "quiet", hint: "→ Done（不要）" };
const DONE: CardOption = { id: "ok", label: "完了", tone: "muted", hint: "→ Done。見たので閉じる" };

export function profileOf(profiles: AgentProfile[], id: string | null | undefined): AgentProfile {
  const key = id || "unassigned";
  if (key === "me") return { id: "me", name: config.ownerName, initial: [...config.ownerName][0] ?? "?", color: "#E9E5DC" };
  const hit = findProfile(profiles, key);
  if (hit) return { ...hit, id: key };
  return profiles.find((p) => p.id === key) ?? { id: key, name: key, initial: key.slice(0, 1).toUpperCase(), color: "#D9D5CC" };
}

/** 伏せる期限。朝は 8 時。morning＝次の朝、week＝次の月曜の朝 */
export function snoozeUntil(kind: SnoozeKind, now = Date.now()): number {
  if (kind === "3h") return now + 3 * 3_600_000;
  const off = tzOffsetMs(now);
  const day = 86_400_000;
  const today8 = Math.floor((now + off) / day) * day + 8 * 3_600_000 - off; // 今日の 8 時
  if (kind === "morning") return today8 > now ? today8 : today8 + day;
  const weekday = new Date(now + off).getUTCDay(); // 0=日
  const days = ((8 - weekday) % 7) || 7; // 次の月曜（今日が月曜なら来週）
  return today8 + days * day;
}

export const INBOX_KINDS: InboxKind[] = ["confirm", "reply", "todo"];
export const isInboxKind = (k: string): k is InboxKind => (INBOX_KINDS as string[]).includes(k);

/** カードの種類の札（短い名詞） */
const INBOX_LABEL: Record<InboxKind, string> = { confirm: "確認", reply: "返信", todo: "対応" };

/**
 * カードの選択肢。エージェントが付けた選択肢（最大3つ）が先頭、その下に あとで・完了・不要（CardView が中央の「完了」を光らせる）。
 * 選択肢を押すと、選んだ内容がタスクの決定として記録され、タスクは Todo になる（任せる先はない）
 */
export function inboxOptions(choices: Task["choices"]): CardOption[] {
  const picked: CardOption[] = (choices ?? []).slice(0, MAX_CHOICES).map((c, i) => ({
    id: choiceId(i),
    label: c.label,
    tone: "default",
    hint: "→ Todo。この選択を記録する",
  }));
  return [...picked, LATER, DONE, DISMISS];
}

/** タスク（Inbox）から作るカード */
export function appTaskCard(t: Task, profiles: AgentProfile[]): Card {
  const who = t.createdBy.startsWith("hermes/") ? t.createdBy.slice("hermes/".length) : t.createdBy;
  return {
    key: `apptask:${t.id}`,
    kind: t.kind,
    agent: findProfile(profiles, who)?.id ?? (who === "app" ? "me" : who),
    title: t.title,
    body: t.body.slice(0, 4000),
    statusLabel: INBOX_LABEL[t.kind],
    createdAt: t.inboxAt,
    options: inboxOptions(t.choices),
    appTaskId: t.id,
    ...(t.ref ? { recordRef: t.ref } : {}),
    source: t.source,
    ...(t.sourceKey && t.source !== "mail" && t.source !== "beeper" ? { ref: t.sourceKey } : {}),
    ...(t.url ? { url: t.url } : {}),
  };
}

export interface CardFilter {
  /** key → この時刻（ms）まで隠す */
  snoozedUntil: Map<string, number>;
  /** key → 判断した時点のカードの createdAt。カードが更新されて新しくなったら再び出す */
  decidedAt: Map<string, number>;
  /** "only": 伏せているカードだけを返す（snoozedUntil を付けて）。既定は伏せているものを除く */
  snoozed?: "hide" | "only";
}

/** Inbox のタスクから、ホームのカードを作る。同じ元（ref）は新しい1枚だけ */
export function deriveCards(profiles: AgentProfile[], filter: CardFilter, tasks: Task[], now = Date.now()): Card[] {
  // 判断済み（判断のあとにカードが新しくなっていないもの）は出さない
  const undecided = (c: Card) => {
    const d = filter.decidedAt.get(c.key);
    return d === undefined || c.createdAt > d;
  };
  return dedupe(tasks.map((t) => appTaskCard(t, profiles)))
    .filter((c) => ((filter.snoozedUntil.get(c.key) ?? 0) > now) === (filter.snoozed === "only"))
    .filter(undecided)
    .map((c) => (filter.snoozed === "only" ? { ...c, snoozedUntil: filter.snoozedUntil.get(c.key) } : c))
    .sort((a, b) => byWait(a, b, now));
}

/** 同じ元（ref）から何度も起こされたら、いちばん新しい1枚だけ出す */
function dedupe(cards: Card[]): Card[] {
  const newest = new Map<string, number>();
  for (const c of cards) if (c.ref && isInboxKind(c.kind)) newest.set(`${c.kind}:${c.ref}`, Math.max(newest.get(`${c.kind}:${c.ref}`) ?? 0, c.createdAt));
  return cards.filter((c) => !(c.ref && isInboxKind(c.kind)) || newest.get(`${c.kind}:${c.ref}`) === c.createdAt);
}

/** 長く待っているもの（古い順）→ 新しいもの（新しい順） */
function byWait(a: Card, b: Card, now: number): number {
  const sa = staleHours(a, now) !== null, sb = staleHours(b, now) !== null;
  if (sa !== sb) return sa ? -1 : 1;
  return sa ? a.createdAt - b.createdAt : b.createdAt - a.createdAt;
}
