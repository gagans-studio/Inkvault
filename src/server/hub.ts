// 状態の持ち主: Inbox のカードの組み立て、判断の実行、通知、画面への配信。
import { syncAgentAvatars } from "./agent-avatars";
import type { AgentProfiles } from "./agent-profiles";
import { mcpAgents, writerNames } from "./mcp-agents";
import type { Card, SnoozeKind, SearchHit, Snapshot } from "../shared/types";
import { choiceIndex } from "../shared/choices";
import type { Config } from "./config";
import { deriveCards, snoozeUntil } from "./model";
import type { Notifier } from "./notify";
import { SearchIndex } from "./search";
import type { Store } from "./store";
import type { TaskStore } from "./tasks";

export class ActError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 | 500 = 400) {
    super(message);
  }
}

export class Hub {
  private subscribers = new Set<(s: Snapshot) => void>();
  private timers: ReturnType<typeof setInterval>[] = [];
  private tasks: TaskStore | null = null;
  private profiles: AgentProfiles | null = null;
  private mcpCache: { at: number; names: string[] } | null = null;
  readonly search: SearchIndex;

  constructor(
    private cfg: Config,
    private store: Store,
    private notifier: Notifier | null,
  ) {
    this.search = new SearchIndex(store.db);
  }

  /** タスクが正本。Inbox のものがカードになる */
  setTasks(t: TaskStore | null) {
    this.tasks = t;
  }

  setProfiles(p: AgentProfiles | null) {
    this.profiles = p;
  }

  snapshot(): Snapshot {
    syncAgentAvatars(this.cfg.profiles, this.cfg.hermesHome);
    return { cards: this.cards(), snoozed: this.cards("only"), agents: this.agents() };
  }

  /** 手で書いた一覧（INKVAULT_PROFILES）＋ MCP でつないで書き込んでいるもの。顔は Hermes の同じ id のもの */
  agents() {
    const now = Date.now();
    if (!this.mcpCache || now - this.mcpCache.at > 5_000) this.mcpCache = { at: now, names: writerNames(this.store.db) };
    const extra = mcpAgents(this.cfg.profiles, [...this.mcpCache.names, ...(this.profiles?.ids() ?? [])]);
    syncAgentAvatars(extra, this.cfg.hermesHome);
    const all = extra.length ? [...this.cfg.profiles, ...extra] : this.cfg.profiles;
    return this.profiles ? this.profiles.overlay(all) : all;
  }

  /** Inbox のカード。snoozed="only" で「あとで」で伏せているものだけ */
  cards(snoozed: "hide" | "only" = "hide"): Card[] {
    const cards = deriveCards(
      this.cfg.profiles,
      { snoozedUntil: this.store.snoozedUntil(), decidedAt: this.store.decidedAt(), snoozed },
      this.tasks?.inbox() ?? [],
    );
    const tasks = this.tasks;
    if (!tasks) return cards;
    // タスクに親があれば、番号と題を添える
    return cards.map((c) => {
      const pid = c.appTaskId ? tasks.get(c.appTaskId)?.parentId : null;
      const p = pid ? tasks.get(pid) : null;
      return p ? { ...c, parent: { id: p.id, ref: p.ref, title: p.title } } : c;
    });
  }

  find(q: string): SearchHit[] {
    const hits = this.search.search(q);
    // 番号（TASK-123）そのものなら、そのタスクを一番上に
    const t = /^[A-Za-z][A-Za-z0-9]{0,9}-\d{1,6}$/.test(q.trim()) ? this.tasks?.byRef(q.trim().toUpperCase()) : null;
    if (!t) return hits;
    const own = hits.find((h) => h.kind === "apptask" && h.ref === String(t.id));
    const top: SearchHit = own ?? { kind: "apptask", ref: String(t.id), title: t.title, snippet: t.ref ?? "", at: t.updatedAt };
    return [top, ...hits.filter((h) => h !== own)];
  }

  subscribe(fn: (s: Snapshot) => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  changed() {
    const s = this.snapshot();
    for (const fn of this.subscribers) fn(s);
    // 受信箱のカードは届いたときに1回だけ知らせる（再通知はしない）
    void this.notifier?.sweep(s.cards, Date.now(), new Set(s.cards.map((c) => c.key)));
  }

  start() {
    this.changed();
    // 再通知・スヌーズ明けのため、変化がなくても1分ごとに見直す
    this.timers.push(setInterval(() => this.changed(), 60_000));
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
  }

  markSeen(key: string) {
    this.store.markSeen(key);
  }

  /** カードにコメントだけ書く（判断はしない）。タスクの記録に残す */
  commentCard(key: string, text: string) {
    const card = [...this.cards(), ...this.cards("only")].find((c) => c.key === key);
    if (!card) throw new ActError("このカードはもう判断済みか、無くなっている", 404);
    const t = text.trim();
    if (card.appTaskId && t) this.tasks?.comment(card.appTaskId, t, "app");
    this.changed();
  }

  /** カードの選択肢を実行する。書いたコメントは、どの選択肢でもタスクに残る。「あとで」でも捨てない */
  act(key: string, optionId: string, text: string, via: string, snooze?: SnoozeKind): void {
    // 伏せているカードも、開いて判断できる
    const card = [...this.cards(), ...this.cards("only")].find((c) => c.key === key);
    if (!card) throw new ActError("このカードはもう判断済みか、無くなっている", 404);
    const opt = card.options.find((o) => o.id === optionId);
    if (!opt) throw new ActError(`選択肢 ${optionId} はこのカードに無い`);
    const note = text.trim();
    const tasks = this.tasks;
    if (!tasks || !card.appTaskId) throw new ActError("タスクが使えない", 404);
    const id = card.appTaskId;

    const record = (ok: boolean, error?: string) =>
      this.store.recordDecision({ key, choice: optionId, text: note, cardCreatedAt: card.createdAt, via, ok, error });

    if (optionId === "later") {
      if (note) tasks.comment(id, note, "app");
      this.store.snooze(key, snooze ? snoozeUntil(snooze) : Date.now() + this.cfg.snoozeMin * 60_000);
      record(true);
      this.store.markSeen(key);
      this.changed();
      return;
    }

    try {
      const t = tasks.get(id);
      if (!t) throw new Error("このタスクは無い");
      switch (optionId) {
        case "ok":
          tasks.decide(id, "done", note, "app", Date.now(), opt.label);
          break;
        case "dismiss":
          // 完了（不要）。元（同じメールのスレッドなど）に新しい動きがあったときだけ、また Inbox に戻る
          tasks.decide(id, "done", note, "app", Date.now(), opt.label, "unneeded");
          break;
        default: {
          // エージェントが付けた選択肢（choice-1〜3）: 選んだ内容を決定として記録し、Todo にする
          const ci = choiceIndex(optionId);
          const ch = ci >= 0 ? t.choices?.[ci] : undefined;
          if (!ch) throw new Error(`タスクのカードに ${optionId} は使えない`);
          const memo = [ch.instruction !== ch.label ? ch.instruction : "", note].filter(Boolean).join("\n\n");
          tasks.decide(id, "todo", memo, "app", Date.now(), ch.label);
        }
      }
      record(true);
      this.search.upsert("decision", `${key}:${Date.now()}`, `${opt.label}: ${card.title}`, [note, card.body].filter(Boolean).join("\n\n"), Date.now());
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      record(false, msg);
      throw new ActError(msg, 500);
    }
    this.store.markSeen(key);
    this.changed();
  }
}
