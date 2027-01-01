// タスク。メール・Beeper・ops から見回りが拾ったものは、まずここに「元の ID 付き」で登録する。
// カード（通知・ホームのウィジェット）は、未読（unread）のタスクの見え方の1つ。判断はタスクに残るので、同じ元がまた来ても起こし直さない。
//
// 状態（2つ）: todo やる（オーナー）／done 完了（理由が不要なら done_reason = unneeded）。
//       未読（unread）は状態ではなく印: 見回り・エージェントが入れたものが付き、開くと消える。
//       完了でも、同じ元に判断より新しい動きがあれば、未読の Todo に戻る（不要は、キーがぴったり同じときだけ。言い換え・似た題名では戻さない）
// 見直し（review_at・slept）: 期日の無い Todo は REVIEW_DAYS 日後に「見直し」で一覧の先頭に出る。寝かせる（slept）と、その日まで期日なしの列に薄く出る
import type { Database } from "bun:sqlite";
import type { AppTaskLinks, AppTaskList, ChatThreads, TaskSummaryItem } from "../shared/types";
import { normalizeTags } from "./memos";
import { normalizeAliases } from "../shared/aliases";
import { normalizeChoices } from "../shared/choices";
import { SearchIndex } from "./search";
import { beeperNetwork, chatRefLabel, type ChatChannel, mailAccountOf, normalizeChatRef } from "../shared/chat-ref";
import { type TaskStatus, TASK_STATUSES, LEGACY_DISMISSED, LEGACY_OPEN, normalizeStatus, REVIEW_DAYS, statusLabel, OPEN, type Task, type TaskEvent, TaskError, type TaskInput, GONE, type UpsertResult, NAME_RE, STATUS_LABEL, KINDS, clean, LOOSE_KEY_SOURCES, keyParts, sameLooseKey, titleScore, TITLE_WINDOW_MS, TAGS, OPEN_CHILDREN, type Row, toTask } from "./task-model";
import { config } from "./config";
import { localDay, tzOffsetMs } from "../shared/time";
import { MAX_FACET_VALUES, type TagMode } from "../shared/memo-filter";
import { TAG_SEP } from "../shared/tag-path";
import type { TaskSort } from "../shared/task-sort";
const DAY_MS = 86_400_000;

export * from "./task-model";

/** 並び替えの ORDER BY。期日が無いものは後ろ。どれも同じ値のときは更新の新しい順 */
const TASK_ORDER: Record<TaskSort, string> = {
  due: "CASE WHEN t.due IS NULL THEN 1 ELSE 0 END, t.due, t.updated_at DESC, t.id DESC",
  updated: "t.updated_at DESC, t.id DESC",
  created: "t.created_at DESC, t.id DESC",
  title: "t.title COLLATE NOCASE, t.id",
};

export class TaskStore {
  /** アプリ全体の検索（/api/search）にも載せる。不要にしたものは外す */
  private search: SearchIndex;

  constructor(
    private db: Database,
    /** 番号の頭（TASK-123 の TASK） */
    private refPrefix = config.taskRefPrefix,
  ) {
    this.search = new SearchIndex(db);
    // プロジェクトはメモと共通（memo_projects）。メモより先に作られても困らないよう、ここでも用意する
    db.exec(`
      CREATE TABLE IF NOT EXISTS memo_projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        source TEXT NOT NULL,
        source_key TEXT,
        url TEXT,
        propose TEXT NOT NULL DEFAULT '[]',
        project_id INTEGER REFERENCES memo_projects(id),
        due TEXT,
        created_by TEXT NOT NULL,
        kanban_id TEXT,
        event_at INTEGER,
        decided_at INTEGER,
        arrived_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS tasks_source ON tasks(source, source_key) WHERE source_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS tasks_status ON tasks(status);
      CREATE INDEX IF NOT EXISTS tasks_kanban ON tasks(kanban_id);
      CREATE TABLE IF NOT EXISTS task_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id INTEGER NOT NULL REFERENCES tasks(id),
        at INTEGER NOT NULL,
        author TEXT NOT NULL,
        kind TEXT NOT NULL,
        text TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS task_events_task ON task_events(task_id);
    `);
    // 2026-12-26: Inbox をやめた（未読の印に）。古い列名を直す
    if ((db.query("PRAGMA table_info(tasks)").all() as { name: string }[]).some((c) => c.name === "inbox_at")) db.exec("ALTER TABLE tasks RENAME COLUMN inbox_at TO arrived_at");
    // 前の取り込みの列。もう使わない
    const cols = (db.query("PRAGMA table_info(tasks)").all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes("ext_updated_at")) db.exec("ALTER TABLE tasks ADD COLUMN ext_updated_at INTEGER");
    if (!cols.includes("ext_synced_at")) db.exec("ALTER TABLE tasks ADD COLUMN ext_synced_at INTEGER");
    // 切り替え: どのタスクにも番号（TASK-123）を付ける。
    if (!cols.includes("ref")) db.exec("ALTER TABLE tasks ADD COLUMN ref TEXT");
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS tasks_ref ON tasks(ref) WHERE ref IS NOT NULL");
    // 親子とつながり
    if (!cols.includes("parent_id")) db.exec("ALTER TABLE tasks ADD COLUMN parent_id INTEGER REFERENCES tasks(id)");
    // エイリアス（別名）。JSON の配列。検索で引くだけ
    if (!cols.includes("aliases")) db.exec("ALTER TABLE tasks ADD COLUMN aliases TEXT NOT NULL DEFAULT '[]'");
    // AI が付ける選択肢（最大3つ）。JSON の配列 [{label, instruction}]
    if (!cols.includes("choices")) db.exec("ALTER TABLE tasks ADD COLUMN choices TEXT NOT NULL DEFAULT '[]'");
    // 2026-12-26: 状態は Todo と Done の2つ。未読は印（unread）、期日の無い Todo は見直しの日（review_at）を持つ。
    // 今ある Inbox（inbox）・AI-Driven（doing）は Todo にし、どれも既読にする（unread の既定は 0）
    if (!cols.includes("unread")) db.exec("ALTER TABLE tasks ADD COLUMN unread INTEGER NOT NULL DEFAULT 0");
    if (!cols.includes("review_at")) db.exec("ALTER TABLE tasks ADD COLUMN review_at TEXT");
    if (!cols.includes("slept")) db.exec("ALTER TABLE tasks ADD COLUMN slept INTEGER NOT NULL DEFAULT 0");
    // 2026-12-31: 返事待ち（Unreply）。開いても消えない印と、そのミュート
    if (!cols.includes("needs_reply")) db.exec("ALTER TABLE tasks ADD COLUMN needs_reply INTEGER NOT NULL DEFAULT 0");
    if (!cols.includes("reply_muted")) db.exec("ALTER TABLE tasks ADD COLUMN reply_muted INTEGER NOT NULL DEFAULT 0");
    // chat カードの宛先。元（source / source_key）とは別に持つ（あとから付けられる）
    if (!cols.includes("chat_ref")) db.exec("ALTER TABLE tasks ADD COLUMN chat_ref TEXT");
    db.exec(`UPDATE tasks SET status = 'todo' WHERE status IN (${LEGACY_OPEN.map((x) => `'${x}'`).join(",")})`);
    db.query("UPDATE tasks SET review_at = ? WHERE status = 'todo' AND due IS NULL AND review_at IS NULL").run(this.reviewDay(Date.now()));
    db.exec(`
      CREATE TABLE IF NOT EXISTS task_tags (
        task_id INTEGER NOT NULL REFERENCES tasks(id),
        tag TEXT NOT NULL,
        PRIMARY KEY (task_id, tag)
      );
      CREATE INDEX IF NOT EXISTS task_tags_tag ON task_tags(tag);
      CREATE TABLE IF NOT EXISTS task_links (
        a INTEGER NOT NULL REFERENCES tasks(id),
        b INTEGER NOT NULL REFERENCES tasks(id),
        kind TEXT NOT NULL,
        PRIMARY KEY (a, b, kind)
      );
      -- 消したタスクの控え: 見回りが同じ元（source・key）をまた入れない／番号を使い回さない
      CREATE TABLE IF NOT EXISTS task_deleted (
        id INTEGER NOT NULL,
        ref TEXT,
        source TEXT NOT NULL,
        source_key TEXT,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS task_deleted_source ON task_deleted(source, source_key);
    `);
    // 2026-10-29: 返事待ちをやめた → 完了へ（元に新しい動きがあれば、これまでどおり未読で戻る）
    const waiting = db.query("SELECT id FROM tasks WHERE status = 'waiting'").all() as { id: number }[];
    for (const w of waiting) {
      const now = Date.now();
      db.query("UPDATE tasks SET status = 'done', decided_at = COALESCE(decided_at, ?), updated_at = ? WHERE id = ?").run(now, now, w.id);
      this.event(w.id, "decide", "app", "返事待ちから完了へ（状態を4つにしたため）", now);
    }
    // 2026-11-08: 「不要」を状態から Done の理由へ。#92 のころのカードの不要（状態は done、記録に「不要」）も合わせる
    // 2026-12-26: 「不要」（Done の理由）を廃止。古い dismissed は Done にし、理由の列とそのトリガーは消す
    db.exec("UPDATE tasks SET status = 'done' WHERE status = 'dismissed'");
    db.exec("DROP TRIGGER IF EXISTS tasks_done_reason");
    if (cols.includes("done_reason")) db.exec("ALTER TABLE tasks DROP COLUMN done_reason");
    for (const t of this.list({ status: TASK_STATUSES, limit: 500 })) this.index(t);
  }

  /** 見直しの日（今から REVIEW_DAYS 日後。アプリのタイムゾーンの日付） */
  private reviewDay(now: number, days = REVIEW_DAYS): string {
    return localDay(now + days * DAY_MS);
  }

  private index(t: Task) {
    const meta = [t.ref, t.project, t.due ? `期日 ${t.due}` : "", t.sourceKey ? `${t.source} ${t.sourceKey}` : t.source, ...(t.aliases ?? [])].filter(Boolean).join(" ");
    this.search.upsert("apptask", String(t.id), t.title, `${meta}\n${t.body}`, t.updatedAt);
  }

  /** 変えたあとに読み直して、索引も合わせる */
  private fresh(id: number): Task {
    const t = this.must(id);
    this.index(t);
    return t;
  }

  private row(where: string, ...args: (string | number)[]): Task | null {
    const r = this.db
      .query(`SELECT t.*, p.name AS project, ${TAGS}, ${OPEN_CHILDREN} FROM tasks t LEFT JOIN memo_projects p ON p.id = t.project_id WHERE ${where}`)
      .get(...args) as Row | null;
    return r ? toTask(r) : null;
  }

  get(id: number): Task | null {
    return this.row("t.id = ?", id);
  }

  byRef(ref: string): Task | null {
    return this.row("t.ref = ?", ref.toUpperCase());
  }

  /** 次の番号（今ある番号の最大＋1） */
  private nextRef(): string {
    const p = this.refPrefix;
    const r = this.db
      .query(`SELECT MAX(CAST(SUBSTR(ref, ?1) AS INTEGER)) AS m FROM (SELECT ref FROM tasks UNION ALL SELECT ref FROM task_deleted) WHERE ref LIKE ?2`)
      .get(p.length + 2, `${p}-%`) as { m: number | null };
    return `${p}-${(r.m ?? 0) + 1}`;
  }

  /** 元の ID がこちらの番号の形（TASK-123）ならそれ、そうでなければ続きの番号 */
  private refFor(source: string, key: string | null): string {
    return this.nextRef();
  }

  /** 番号の無いタスクに番号を付ける（切り替えの前に作られたもの）。付けた件数 */
  assignRefs(): number {
    const rows = this.db.query("SELECT id, source, source_key FROM tasks WHERE ref IS NULL ORDER BY id").all() as { id: number; source: string; source_key: string | null }[];
    for (const r of rows) {
      this.db.query("UPDATE tasks SET ref = ? WHERE id = ?").run(this.refFor(r.source, r.source_key), r.id);
      this.fresh(r.id);
    }
    return rows.length;
  }

  private must(id: number): Task {
    const t = this.get(id);
    if (!t) throw new TaskError("このタスクは無い", 404);
    return t;
  }

  /** 同じ元で、キーが「<prefix>:」で始まる、まだ終わっていないタスクがあるか（同じチャットの続きを別のタスクにしない） */
  hasOpenByKeyPrefix(source: string, prefix: string): boolean {
    const like = `${prefix.replace(/[\\%_]/g, "\\$&")}:%`;
    return !!this.db.query("SELECT 1 FROM tasks WHERE source = ? AND source_key LIKE ? ESCAPE '\\' AND status <> 'done' LIMIT 1").get(source, like);
  }

  /** そのチャットを chat カードの宛先にした、まだ終わっていないタスクがあるか（取り込みが同じチャットのタスクを増やさない） */
  /** 同じメール（`mail:<アカウント>:<番号>`）の chat カードを付けた、まだ終わっていないタスクがあるか */
  hasOpenByChatRef(chat: string): boolean {
    if (chat.startsWith("mail:")) return !!this.db.query("SELECT 1 FROM tasks WHERE chat_ref = ? AND status <> 'done' LIMIT 1").get(chat);
    return !!this.db.query("SELECT 1 FROM tasks WHERE (chat_ref = ? OR chat_ref LIKE ?) AND status <> 'done' LIMIT 1").get(`beeper:${chat}`, `beeper:${chat}:%`);
  }

  bySource(source: string, key: string): Task | null {
    return this.row("t.source = ? AND t.source_key = ?", source, key);
  }

  /**
   * 見回りがキーを自分で考える元（ops）は、同じ件でも回ごとに揺れる（domain:x.com:icann-verification → domain:x.com:icann-verify → domain:x.com）。
   * ぴったりが無ければ、同じ元・同じ先頭の部分で、残りの単語がほぼ重なるもの（いちばん新しいもの）を同じ件とみなす
   */
  byLooseKey(source: string, key: string): Task | null {
    if (!LOOSE_KEY_SOURCES.has(source)) return null;
    const [head] = keyParts(key);
    const rows = this.db
      .query("SELECT id, source_key FROM tasks WHERE source = ? AND source_key LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT 200")
      .all(source, `${head.replace(/[\\%_]/g, "\\$&")}:%`) as { id: number; source_key: string }[];
    const hit = rows.find((r) => sameLooseKey(r.source_key, key));
    return hit ? this.get(hit.id) : null;
  }

  /** キーで見つからないとき、題名がほぼ同じもの（直近 30 日・いちばん近いもの）を同じ件とみなす */
  byTitle(title: string, now = Date.now()): Task | null {
    const rows = this.db
      .query("SELECT id, title FROM tasks WHERE created_at >= ? ORDER BY updated_at DESC LIMIT 300")
      .all(now - TITLE_WINDOW_MS) as { id: number; title: string }[];
    let best: { id: number; score: number } | null = null;
    for (const r of rows) {
      const score = titleScore(title, r.title);
      if (score && (!best || score > best.score)) best = { id: r.id, score };
    }
    return best ? this.get(best.id) : null;
  }

  private projectId(name: string | null | undefined, now: number): number | null {
    const v = clean(name ?? "").slice(0, 60);
    if (!v) return null;
    this.db.query("INSERT INTO memo_projects (name, created_at) VALUES (?, ?) ON CONFLICT(name) DO NOTHING").run(v, now);
    return (this.db.query("SELECT id FROM memo_projects WHERE name = ?").get(v) as { id: number }).id;
  }

  private event(id: number, kind: TaskEvent["kind"], author: string, text: string, at: number) {
    this.db.query("INSERT INTO task_events (task_id, at, author, kind, text) VALUES (?, ?, ?, ?, ?)").run(id, at, author, kind, text.slice(0, 8000));
  }

  /** 入力を確かめて揃える */
  private normalize(i: TaskInput) {
    const source = clean(i.source ?? "").toLowerCase();
    if (!NAME_RE.test(source)) throw new TaskError("source は英小文字・数字・-_（例: mail, beeper, ops）", 400);
    const key = clean(i.key ?? "").slice(0, 300);
    if (!key) throw new TaskError("key（元の ID: メールのスレッド ID など）が要る", 400);
    const title = clean(i.title ?? "").slice(0, 200);
    if (!title) throw new TaskError("title が要る", 400);
    const due = i.due ? clean(i.due) : null;
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new TaskError("due は YYYY-MM-DD", 400);
    const url = i.url && /^https?:\/\/\S+$/.test(i.url.trim()) ? i.url.trim().slice(0, 1000) : null;
    return {
      source,
      key,
      title,
      body: (i.body ?? "").trim().slice(0, 20_000),
      kind: KINDS[clean(i.kind ?? "todo").toLowerCase()] ?? "todo",
      url,
      propose: [...new Set((i.propose ?? []).map((p) => p.toLowerCase().trim()).filter((p): p is "kanban" | "task" => p === "kanban" || p === "task"))],
      choices: normalizeChoices(i.choices),
      project: i.project,
      due,
      eventAt: typeof i.eventAt === "number" && Number.isFinite(i.eventAt) ? Math.round(i.eventAt) : null,
      /** 状態を付けて来たもの（計画の段・子）は既読、省いたものは未読 */
      unread: !(i.status === "todo" || i.status === "doing"),
    };
  }

  /**
   * 見回りからの登録。同じ元（source + key）は1件にまとめる:
   *   無い → 作る（未読の Todo＝カードになる）
   *   開いている → 中身が変わっていれば書き換える（状態はそのまま）
   *   完了 → 元に判断より新しい動き（eventAt）があれば未読の Todo に戻す。無ければ何もしない
   * キーで無ければ、ops の揺れたキー → 題名がほぼ同じもの、の順に同じ件を探す。
   */
  upsert(input: TaskInput, author: string, now = Date.now()): UpsertResult {
    const v = this.normalize(input);
    return this.db.transaction((): UpsertResult => {
      const exact = this.bySource(v.source, v.key);
      // 消したタスクは返すものが無い（呼び出し側は ignored なら task を見ない。inkvault-task には null で返る）
      if (!exact && this.wasDeleted(v.source, v.key)) return { action: "ignored", reason: "オーナーが削除済み", task: null as unknown as Task };
      let cur = exact ?? this.byLooseKey(v.source, v.key) ?? this.byTitle(v.title, now);
      // 題名が近いだけで、チャットが違う Beeper のタスクはまとめない（「A（Instagram）」と「B（Instagram）」は別の人。
      // まとめると題名・本文が別の人のものに書き換わり、返信欄は元のチャットのまま残る）
      if (cur && !exact && cur.source === "beeper" && v.source === "beeper") {
        const a = /^(?:beeper:)?(\d{1,9}):\d+$/.exec(cur.sourceKey ?? "")?.[1];
        const b = /^(?:beeper:)?(\d{1,9}):\d+$/.exec(v.key)?.[1];
        if (a && b && a !== b) cur = null;
      }
      if (cur && !exact) {
        // 別のキーで来た同じ件
        const note = `同じ件が別の元からも来た（${v.source}: ${v.key}）`;
        if (!this.db.query("SELECT 1 FROM task_events WHERE task_id = ? AND text = ?").get(cur.id, note)) this.event(cur.id, "update", author, note, now);
      }
      if (!cur) {
        const r = this.db
          .query(
            `INSERT INTO tasks (ref, title, body, kind, status, source, source_key, url, propose, choices, project_id, due, created_by, event_at, arrived_at, created_at, updated_at, unread, review_at, needs_reply)
             VALUES (?, ?, ?, ?, 'todo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(this.refFor(v.source, v.key), v.title, v.body, v.kind, v.source, v.key, v.url, JSON.stringify(v.propose), JSON.stringify(v.choices), this.projectId(v.project, now), v.due, author, v.eventAt, now, now, now, v.unread ? 1 : 0, v.due ? null : this.reviewDay(now), v.unread && (v.source === "beeper" || v.source === "mail") ? 1 : 0);
        const id = Number(r.lastInsertRowid);
        this.event(id, "create", author, `${v.source}: ${v.key}${v.unread ? "" : "（既読の Todo で登録）"}`, now);
        return { action: "created", task: this.fresh(id) };
      }
      const newer = v.eventAt !== null && v.eventAt > (cur.decidedAt ?? cur.createdAt) && v.eventAt > (cur.eventAt ?? 0);
      if (cur.status === "done" && !newer) return { action: "ignored", reason: "完了（判断のあとに元の新しい動きが無い）", task: cur };
      const newChoices = JSON.stringify(v.choices);
      // 選択肢は、付けて来たときだけ入れ替える（付けずに来た更新で消さない）
      const choicesChanged = v.choices.length > 0 && newChoices !== JSON.stringify(cur.choices ?? []);
      const changed = v.title !== cur.title || v.body !== cur.body || v.url !== cur.url || v.due !== cur.due || choicesChanged;
      // 完了したものは、元に新しい動きがあれば未読の Todo に戻す（返事が来た・催促が来た。オーナーの手が要るかもしれない）
      const reopen = cur.status === "done" && newer;
      if (!changed && !reopen && !(v.eventAt && v.eventAt > (cur.eventAt ?? 0))) return { action: "unchanged", task: cur };
      const at = Math.max(now, cur.updatedAt + 1);
      this.db
        .query(
          `UPDATE tasks SET title = ?, body = ?, url = ?, due = COALESCE(?, due), kind = ?, propose = ?, choices = CASE WHEN ? = '[]' THEN choices ELSE ? END,
             event_at = MAX(COALESCE(event_at, 0), COALESCE(?, 0)), status = ?, arrived_at = ?, unread = CASE WHEN ? THEN 1 ELSE unread END, needs_reply = CASE WHEN ? AND reply_muted = 0 THEN 1 ELSE needs_reply END,
             review_at = CASE WHEN ? THEN NULL WHEN ? THEN ? ELSE review_at END, slept = CASE WHEN ? THEN 0 ELSE slept END, updated_at = ? WHERE id = ?`,
        )
        .run(v.title, v.body, v.url, v.due, v.kind, JSON.stringify(v.propose), newChoices, newChoices, v.eventAt, reopen ? "todo" : cur.status, reopen ? at : cur.arrivedAt, reopen ? 1 : 0, reopen ? 1 : 0, v.due ? 1 : 0, reopen ? 1 : 0, this.reviewDay(at), reopen ? 1 : 0, at, cur.id);
      this.event(cur.id, reopen ? "reopen" : "update", author, reopen ? "元に新しい動きがあったので、未読の Todo に戻した" : "見回りが中身を更新した", at);
      return { action: reopen ? "reopened" : "updated", task: this.fresh(cur.id) };
    })();
  }

  /**
   * エージェント（inkvault-task）が状態を動かす。誰が登録したタスクでも動かせる。誰が動かしたかは記録に残る。
   * 作業が終わったら完了・実態に合わせて直す、のため（inbox・doing は Todo として受ける）
   */
  setStatusBy(id: number, input: string, note: string, author: string, now = Date.now()): Task {
    const t = this.must(id);
    const status = input === LEGACY_DISMISSED ? "done" : normalizeStatus(input);
    if (!status) throw new TaskError("状態は todo・done", 400);
    if (t.status === status) return t;
    return this.decide(id, status, note, author, now, statusLabel(status));
  }

  /** オーナーの判断。note はタスクの記録に残す */
  decide(id: number, status: TaskStatus, note: string, author: string, now = Date.now(), label = ""): Task {
    return this.db.transaction(() => {
      const cur = this.must(id);
      const at = Math.max(now, cur.updatedAt + 1);
      this.db.query("UPDATE tasks SET status = ?, decided_at = ?, updated_at = ?, unread = 0, needs_reply = CASE WHEN ? = 'done' THEN 0 ELSE needs_reply END WHERE id = ?").run(status, at, at, status, id);
      this.event(id, "decide", author, [label || status, note.trim()].filter(Boolean).join(": "), at);
      return this.fresh(id);
    })();
  }

  /** PR のマージなどで済みにする（開いているときだけ）。済みにしたら true */
  closeByRef(ref: string, text: string, author: string, now = Date.now()): boolean {
    const t = this.byRef(ref);
    if (!t || !OPEN.includes(t.status)) return false;
    this.decide(t.id, "done", text, author, now, "済み");
    return true;
  }

  /**
   * 繰り返しのルールが作る回。元（source + key）がぴったり同じものは1度しか作らない（消した回も作り直さない）。
   * upsert と違い、題名が近い別のタスクとは混ぜない（毎週同じ題名で来るため）。作ったら Todo（オーナーがやる）
   */
  spawn(input: { source: string; key: string; title: string; body: string; project: string | null; due: string }, author: string, now = Date.now()): Task | null {
    return this.db.transaction(() => {
      if (this.bySource(input.source, input.key) || this.wasDeleted(input.source, input.key)) return null;
      const r = this.db
        .query(
          `INSERT INTO tasks (ref, title, body, kind, status, source, source_key, project_id, due, created_by, arrived_at, created_at, updated_at)
           VALUES (?, ?, ?, 'todo', 'todo', ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(this.nextRef(), clean(input.title).slice(0, 200), input.body.slice(0, 20_000), input.source, input.key, this.projectId(input.project, now), input.due, author, now, now, now);
      const id = Number(r.lastInsertRowid);
      this.event(id, "create", author, `繰り返しのルールから（期日 ${input.due}）`, now);
      return this.fresh(id);
    })();
  }

  /** 画面で足したタスク（元は app、key は無し）。既定は「オーナーがやる」 */
  create(input: { title: string; body?: string; project?: string | null; due?: string | null; status?: TaskStatus; parentId?: number | null; tags?: string[]; aliases?: string[] }, author: string, now = Date.now()): Task {
    const title = clean(input.title ?? "").slice(0, 200);
    if (!title) throw new TaskError("題が要る", 400);
    const due = input.due ? clean(input.due) : null;
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new TaskError("期日は YYYY-MM-DD", 400);
    const status = normalizeStatus(input.status) ?? "todo";
    return this.db.transaction(() => {
      const r = this.db
        .query(
          `INSERT INTO tasks (ref, title, body, kind, status, source, source_key, project_id, due, created_by, arrived_at, created_at, updated_at, review_at)
           VALUES (?, ?, ?, 'todo', ?, 'app', NULL, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(this.nextRef(), title, (input.body ?? "").slice(0, 20_000), status, this.projectId(input.project, now), due, author, now, now, now, due || status === "done" ? null : this.reviewDay(now));
      const id = Number(r.lastInsertRowid);
      this.event(id, "create", author, "画面で追加", now);
      if (input.tags?.length) this.setTags(id, normalizeTags(input.tags));
      if (input.aliases?.length) this.db.query("UPDATE tasks SET aliases = ? WHERE id = ?").run(JSON.stringify(normalizeAliases(input.aliases)), id);
      if (input.parentId) {
        const parent = this.must(input.parentId);
        this.db.query("UPDATE tasks SET parent_id = ? WHERE id = ?").run(parent.id, id);
        // 親のプロジェクトを引き継ぐ（指定が無ければ）
        if (!input.project && parent.project) this.db.query("UPDATE tasks SET project_id = (SELECT id FROM memo_projects WHERE name = ?) WHERE id = ?").run(parent.project, id);
      }
      return this.fresh(id);
    })();
  }

  /**
   * 画面からの書き換え（題・本文・プロジェクト・期日・状態）。渡したものだけ変わる。
   * baseUpdatedAt を渡すと、その後にほか（見回り・別の端末）が変えていたら 409
   */
  update(
    id: number,
    patch: { title?: string; body?: string; project?: string | null; due?: string | null; status?: TaskStatus; tags?: string[]; aliases?: string[]; note?: string; /** chat カードの宛先（形は shared/chat-ref.ts）。null か空で外す */ chatRef?: string | null; baseUpdatedAt?: number; /** 寝かせる日（YYYY-MM-DD）。null で起こす（見直しの日を今日から数え直す） */ sleepUntil?: string | null },
    author: string,
    now = Date.now(),
  ): Task {
    return this.db.transaction(() => {
      const cur = this.must(id);
      if (patch.baseUpdatedAt !== undefined && patch.baseUpdatedAt !== cur.updatedAt) throw new TaskError("ほかで書き換えられています。開き直してください", 409);
      const title = patch.title !== undefined ? clean(patch.title).slice(0, 200) : cur.title;
      if (!title) throw new TaskError("題が要る", 400);
      const due = patch.due !== undefined ? (patch.due ? clean(patch.due) : null) : cur.due;
      if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new TaskError("期日は YYYY-MM-DD", 400);
      const body = patch.body !== undefined ? patch.body.slice(0, 20_000) : cur.body;
      const project = patch.project !== undefined ? clean(patch.project ?? "") || null : cur.project;
      const status = normalizeStatus(patch.status) ?? cur.status;
      const changed: string[] = [];
      if (title !== cur.title) changed.push("題");
      if (body !== cur.body) changed.push("本文");
      if (project !== cur.project) changed.push(`プロジェクト → ${project ?? "未仕訳"}`);
      if (due !== cur.due) changed.push(`期日 → ${due ?? "なし"}`);
      const tags = patch.tags !== undefined ? normalizeTags(patch.tags) : cur.tags;
      if (tags.join("\n") !== cur.tags.join("\n")) changed.push(`タグ → ${tags.length ? tags.map((t) => `#${t}`).join(" ") : "未仕訳"}`);
      const aliases = patch.aliases !== undefined ? normalizeAliases(patch.aliases) : (cur.aliases ?? []);
      if (aliases.join("\n") !== (cur.aliases ?? []).join("\n")) changed.push(`エイリアス → ${aliases.length ? aliases.join("、") : "なし"}`);
      let chatRef = cur.chatRef ?? null;
      if (patch.chatRef !== undefined) {
        const raw = (patch.chatRef ?? "").trim();
        chatRef = raw ? normalizeChatRef(raw) : null;
        if (raw && !chatRef) throw new TaskError("chat の宛先の形が違う（Beeper は 120 か 120:24379、メールは personal:11045）", 400);
        if (chatRef !== (cur.chatRef ?? null)) changed.push(`chat → ${chatRef ? chatRefLabel(chatRef) : "外した"}`);
      }
      const statusChanged = status !== cur.status;
      // 見直し: 期日があれば無い。期日を外した・Todo に戻した・起こしたときは今日から数え直す。寝かせると、その日まで薄く出す
      const sleepUntil = patch.sleepUntil !== undefined ? (patch.sleepUntil ? clean(patch.sleepUntil) : null) : undefined;
      if (sleepUntil && !/^\d{4}-\d{2}-\d{2}$/.test(sleepUntil)) throw new TaskError("寝かせる日は YYYY-MM-DD", 400);
      let reviewAt = cur.reviewAt;
      let slept = cur.slept;
      if (due || status === "done") {
        reviewAt = null;
        slept = false;
      } else if (sleepUntil) {
        reviewAt = sleepUntil;
        slept = true;
      } else if (sleepUntil === null || !reviewAt || (cur.due && !due) || cur.status === "done") {
        reviewAt = this.reviewDay(now);
        slept = false;
      }
      if (sleepUntil) changed.push(`寝かせた（${sleepUntil}まで）`);
      else if (sleepUntil === null && cur.slept) changed.push("寝かせるのをやめた");
      if (!changed.length && !statusChanged && !patch.note?.trim() && reviewAt === cur.reviewAt && slept === cur.slept && !cur.unread) return cur;
      const at = Math.max(now, cur.updatedAt + 1);
      this.db
        .query(
          `UPDATE tasks SET title = ?, body = ?, project_id = ?, due = ?, status = ?, updated_at = ?,
             decided_at = CASE WHEN ? THEN ? ELSE decided_at END, unread = 0, needs_reply = CASE WHEN ? = 'done' THEN 0 ELSE needs_reply END, review_at = ?, slept = ? WHERE id = ?`,
        )
        .run(title, body, this.projectId(project, at), due, status, at, statusChanged ? 1 : 0, at, status, reviewAt, slept ? 1 : 0, id);
      if (patch.tags !== undefined) this.setTags(id, tags);
      if (patch.aliases !== undefined) this.db.query("UPDATE tasks SET aliases = ? WHERE id = ?").run(JSON.stringify(aliases), id);
      if (patch.chatRef !== undefined) this.db.query("UPDATE tasks SET chat_ref = ? WHERE id = ?").run(chatRef, id);
      if (changed.length) this.event(id, "update", author, changed.join("・"), at);
      if (statusChanged || patch.note?.trim()) this.event(id, "decide", author, [statusChanged ? statusLabel(status) : "", patch.note?.trim() ?? ""].filter(Boolean).join(": "), at);
      return this.fresh(id);
    })();
  }

  /** 開いた（既読にする）。タスクの中身を表示したときに呼ぶ。更新時刻は動かさない */
  markRead(id: number): Task {
    this.must(id);
    this.db.query("UPDATE tasks SET unread = 0 WHERE id = ? AND unread = 1").run(id);
    return this.must(id);
  }

  private setTags(id: number, tags: string[]) {
    this.db.query("DELETE FROM task_tags WHERE task_id = ?").run(id);
    const ins = this.db.query("INSERT OR IGNORE INTO task_tags (task_id, tag) VALUES (?, ?)");
    for (const t of tags) ins.run(id, t);
  }

  comment(id: number, text: string, author: string, now = Date.now()): Task {
    const t = text.trim();
    if (!t) throw new TaskError("コメントが空", 400);
    this.must(id);
    this.event(id, "comment", author, t, now);
    // 自分（画面）以外、つまり AI からのコメントは、開いていない Todo を未読にする
    if (author !== "app") this.markUnread(id);
    return this.must(id);
  }

  /** 新しい動きがあった（未読にする）。開いている Todo だけ。更新時刻は動かさない */
  markUnread(id: number): Task {
    this.must(id);
    this.db.query("UPDATE tasks SET unread = 1 WHERE id = ? AND status = 'todo' AND unread = 0").run(id);
    // 返事待ち（Unreply）にもする。ミュート中は付けない。開いても消えない
    this.db.query("UPDATE tasks SET needs_reply = 1 WHERE id = ? AND status = 'todo' AND reply_muted = 0 AND needs_reply = 0").run(id);
    return this.must(id);
  }

  /** 返した（返事待ちを消す）。メール・Beeper の返信を送ったとき、エージェントに話しかけたときに呼ぶ */
  markReplied(id: number): Task {
    this.must(id);
    this.db.query("UPDATE tasks SET needs_reply = 0 WHERE id = ? AND needs_reply = 1").run(id);
    return this.must(id);
  }

  /** 返事待ちのミュート（返事待ちの印を消し、新しい連絡でも付けない）。解除すると、また付くようになる */
  setReplyMuted(id: number, muted: boolean): Task {
    this.must(id);
    this.db.query("UPDATE tasks SET reply_muted = ?, needs_reply = CASE WHEN ? THEN 0 ELSE needs_reply END WHERE id = ?").run(muted ? 1 : 0, muted ? 1 : 0, id);
    return this.must(id);
  }

  events(id: number): TaskEvent[] {
    this.must(id);
    return this.db.query("SELECT id, at, author, kind, text FROM task_events WHERE task_id = ? ORDER BY at DESC, id DESC").all(id) as TaskEvent[];
  }

  /**
   * レポート用: 今日（期限が今日まで・期限切れ）、今週（明日〜日曜）、進行中（任せた・期限なし）、今週終えた（月曜から）、
   * 自分のタスク（Todo 全件。期限のあるものを期限順に、続けて期限なしを長く動いていない順に）。
   * 日付はアプリのタイムゾーン（id は番号、url はタスクの画面）
   */
  summary(now = Date.now()): { today: TaskSummaryItem[]; week: TaskSummaryItem[]; doing: TaskSummaryItem[]; done: TaskSummaryItem[]; mine: TaskSummaryItem[] } {
    const off = tzOffsetMs(now);
    const j = new Date(now + off);
    const today = j.toISOString().slice(0, 10);
    const dow = (j.getUTCDay() + 6) % 7;
    const monday = Date.UTC(j.getUTCFullYear(), j.getUTCMonth(), j.getUTCDate() - dow);
    const weekEnd = new Date(monday + 6 * 86_400_000).toISOString().slice(0, 10);
    const weekStartMs = monday - off;
    const row = (t: Task, due: string | null): TaskSummaryItem => ({
      id: t.ref ?? `#${t.id}`,
      title: t.title,
      url: `#/todo/${t.id}`,
      state: STATUS_LABEL[t.status],
      due,
      ...(due && t.status !== "done" && due < today ? { overdue: true } : {}),
    });
    const open = this.list({ status: ["todo"], limit: 500 });
    const byDue = (a: TaskSummaryItem, b: TaskSummaryItem) => (a.due ?? "9").localeCompare(b.due ?? "9");
    const done = (
      this.db
        .query(`SELECT t.*, p.name AS project, ${TAGS} FROM tasks t LEFT JOIN memo_projects p ON p.id = t.project_id WHERE t.status = 'done' AND t.decided_at >= ? ORDER BY t.decided_at DESC`)
        .all(weekStartMs) as Row[]
    ).map(toTask);
    return {
      today: open.filter((t) => t.due && t.due <= today).map((t) => row(t, t.due)).sort(byDue),
      week: open.filter((t) => t.due && t.due > today && t.due <= weekEnd).map((t) => row(t, t.due)).sort(byDue),
      doing: [],
      done: done.map((t) => row(t, localDay(t.decidedAt ?? t.updatedAt))),
      mine: open
        .filter((t) => t.status === "todo")
        .sort((a, b) => (a.due ?? "9").localeCompare(b.due ?? "9") || a.updatedAt - b.updatedAt)
        .map((t) => ({ ...row(t, t.due), project: t.project, idleDays: Math.max(0, Math.floor((now - t.updatedAt) / 86_400_000)) })),
    };
  }

  /** 親を付ける・外す（自分や自分の子孫は親にできない） */
  setParent(id: number, parentId: number | null, author: string, now = Date.now()): Task {
    const cur = this.must(id);
    if (parentId !== null) {
      const parent = this.must(parentId);
      for (let p: Task | null = parent; p; p = p.parentId ? this.get(p.parentId) : null)
        if (p.id === id) throw new TaskError("自分の子孫を親にはできない", 400);
      if (cur.parentId === parentId) return cur;
    } else if (cur.parentId === null) return cur;
    const at = Math.max(now, cur.updatedAt + 1);
    this.db.query("UPDATE tasks SET parent_id = ?, updated_at = ? WHERE id = ?").run(parentId, at, id);
    const p = parentId ? this.get(parentId) : null;
    this.event(id, "update", author, p ? `親を ${p.ref ?? `#${p.id}`} にした` : "親を外した", at);
    return this.fresh(id);
  }

  /** つながりを足す・外す。kind: blocks（a が b を止めている）／related（向きなし） */
  link(a: number, b: number, kind: "blocks" | "related", on: boolean, author: string, now = Date.now()) {
    if (a === b) throw new TaskError("同じタスクはつなげない", 400);
    const ta = this.must(a);
    const tb = this.must(b);
    const [x, y] = kind === "related" && a > b ? [b, a] : [a, b];
    if (on) this.db.query("INSERT OR IGNORE INTO task_links (a, b, kind) VALUES (?, ?, ?)").run(x, y, kind);
    else this.db.query("DELETE FROM task_links WHERE a = ? AND b = ? AND kind = ?").run(x, y, kind);
    const label = kind === "blocks" ? "止めている" : "関連";
    this.event(a, "update", author, `${tb.ref ?? `#${b}`} を${label}${on ? "に足した" : "から外した"}`, now);
    this.event(b, "update", author, `${ta.ref ?? `#${a}`} と${on ? "つながった" : "のつながりを外した"}（${label}）`, now);
  }

  private wasDeleted(source: string, key: string | null): boolean {
    return !!key && !!this.db.query("SELECT 1 FROM task_deleted WHERE source = ? AND source_key = ?").get(source, key);
  }

  /**
   * タスクを消す（長押しのメニューから）。記録・タグ・つながりも消し、サブタスクは1つ上の親に付け替える。
   * 控え（task_deleted）を残すので、見回りが同じ元から入れ直したり、番号が使い回されたりはしない
   */
  remove(id: number, author: string, now = Date.now()): void {
    const t = this.must(id);
    this.db.transaction(() => {
      this.db.query("UPDATE tasks SET parent_id = ? WHERE parent_id = ?").run(t.parentId, id);
      this.db.query("DELETE FROM task_tags WHERE task_id = ?").run(id);
      this.db.query("DELETE FROM task_links WHERE a = ?1 OR b = ?1").run(id);
      this.db.query("DELETE FROM task_events WHERE task_id = ?").run(id);
      this.db.query("DELETE FROM tasks WHERE id = ?").run(id);
      this.db.query("INSERT INTO task_deleted (id, ref, source, source_key, title, author, at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, t.ref, t.source, t.sourceKey, t.title, author, now);
    })();
    this.search.remove("apptask", String(id));
  }

  links(id: number): AppTaskLinks {
    const t = this.must(id);
    const q = (sql: string) => (this.db.query(`SELECT t.*, p.name AS project, ${TAGS}, ${OPEN_CHILDREN} FROM tasks t LEFT JOIN memo_projects p ON p.id = t.project_id WHERE ${sql}`).all(id) as Row[]).map(toTask);
    return {
      parent: t.parentId ? this.get(t.parentId) : null,
      // 子は一覧の中でも開くので、孫の数（openChildren）も付く
      children: q("t.parent_id = ? ORDER BY CASE WHEN t.status = 'done' THEN 1 ELSE 0 END, t.due IS NULL, t.due, t.id"),
      blocks: q("t.id IN (SELECT b FROM task_links WHERE a = ? AND kind = 'blocks')"),
      blockedBy: q("t.id IN (SELECT a FROM task_links WHERE b = ? AND kind = 'blocks')"),
      related: (this.db
        .query(
          `SELECT t.*, p.name AS project, ${TAGS} FROM tasks t LEFT JOIN memo_projects p ON p.id = t.project_id
           WHERE t.id IN (SELECT b FROM task_links WHERE a = ?1 AND kind = 'related' UNION SELECT a FROM task_links WHERE b = ?1 AND kind = 'related')`,
        )
        .all(id) as Row[]).map(toTask),
    };
  }

  /** 開いている子の数（一覧で「サブ n」と出す） */
  openChildCounts(): Map<number, number> {
    const rows = this.db.query("SELECT parent_id AS p, COUNT(*) AS n FROM tasks WHERE parent_id IS NOT NULL AND status = 'todo' GROUP BY parent_id").all() as { p: number; n: number }[];
    return new Map(rows.map((r) => [r.p, r.n]));
  }

  /** 未読の Todo（カードにするもの）。届いた順 */
  unread(): Task[] {
    return (this.db.query(`SELECT t.*, p.name AS project, ${TAGS} FROM tasks t LEFT JOIN memo_projects p ON p.id = t.project_id WHERE t.status = 'todo' AND t.unread = 1 ORDER BY t.arrived_at`).all() as Row[]).map(toTask);
  }

  /** 状態の絞り込み以外（プロジェクト・タグ・元・語）の条件 */
  private filters(opts: { source?: string; q?: string; project?: string | null; tag?: string | null; projects?: string[]; tags?: string[]; tagMode?: TagMode; hideDoneApprovals?: boolean; dueFrom?: string; dueTo?: string; doneFrom?: number }) {
    const where: string[] = [];
    const args: (string | number)[] = [];
    // 完了した時刻がこれ以降のもの（「今日 Done にしたもの」）
    if (opts.doneFrom !== undefined) {
      where.push("t.decided_at >= ?");
      args.push(opts.doneFrom);
    }
    // 片付いた承認依頼は記録なので、Done の一覧では既定で見せない（まだカードの承認依頼は残す）
    if (opts.hideDoneApprovals) where.push("NOT (t.source = 'perm' AND t.status = 'done')");
    // タグ: and（全部持つ）／or（どれかを持つ）。email を選ぶと email/… も入る。メモと同じ基準（shared/memo-filter.ts）
    const tagList = (opts.tags ?? (opts.tag ? [opts.tag] : [])).slice(0, MAX_FACET_VALUES);
    if (tagList.length) {
      const one = "EXISTS (SELECT 1 FROM task_tags x WHERE x.task_id = t.id AND (x.tag = ? OR substr(x.tag, 1, ?) = ?))";
      where.push(`(${tagList.map(() => one).join(opts.tagMode === "or" ? " OR " : " AND ")})`);
      for (const t of tagList) args.push(t, t.length + TAG_SEP.length, t + TAG_SEP);
    }
    // プロジェクト: どれか（"" は未仕訳）。束の名前を選ぶと、その下も入る。project（1つ）は projects の古い呼び方
    const wantProjects = (opts.projects ?? (typeof opts.project === "string" ? [opts.project] : [])).slice(0, MAX_FACET_VALUES);
    if (wantProjects.length) {
      const named = wantProjects.filter((p) => p !== "");
      const one = "(p.name = ? OR substr(p.name, 1, ?) = ?)";
      where.push(`(${[...(wantProjects.includes("") ? ["t.project_id IS NULL"] : []), ...named.map(() => one)].join(" OR ")})`);
      for (const n of named) args.push(n, n.length + TAG_SEP.length, n + TAG_SEP);
    }
    // 期日の範囲（カレンダー用。YYYY-MM-DD の両端を含む）
    if (opts.dueFrom) {
      where.push("t.due >= ?");
      args.push(opts.dueFrom);
    }
    if (opts.dueTo) {
      where.push("t.due <= ?");
      args.push(opts.dueTo);
    }
    if (opts.source) {
      where.push("t.source = ?");
      args.push(opts.source);
    }
    for (const w of clean(opts.q ?? "").split(" ").filter(Boolean).slice(0, 8)) {
      const like = `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push("(t.title LIKE ? ESCAPE '\\' OR t.body LIKE ? ESCAPE '\\' OR t.source_key LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM json_each(t.aliases) a WHERE a.value LIKE ? ESCAPE '\\'))");
      args.push(like, like, like, like);
    }
    return { where, args };
  }

  list(opts: { status?: (TaskStatus | typeof LEGACY_DISMISSED)[]; source?: string; q?: string; project?: string | null; tag?: string | null; projects?: string[]; tags?: string[]; tagMode?: TagMode; sort?: TaskSort; hideDoneApprovals?: boolean; dueFrom?: string; dueTo?: string; doneFrom?: number; limit?: number } = {}): Task[] {
    const { where, args } = this.filters(opts);
    const wanted = opts.status ?? OPEN;
    const statuses = wanted.filter((s): s is TaskStatus => (TASK_STATUSES as string[]).includes(s));
    // 古い dismissed の指定は Done として扱う（inkvault-task の --status dismissed）
    if (wanted.includes(LEGACY_DISMISSED) && !statuses.includes("done")) statuses.push("done");
    where.unshift(`(t.status IN (${statuses.map(() => "?").join(",") || "''"}))`);
    args.unshift(...statuses);
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
    return (
      this.db
        .query(
          `SELECT t.*, p.name AS project, ${TAGS}, ${OPEN_CHILDREN} FROM tasks t LEFT JOIN memo_projects p ON p.id = t.project_id WHERE ${where.join(" AND ")}
           ORDER BY ${TASK_ORDER[opts.sort ?? "due"]} LIMIT ${limit}`,
        )
        .all(...args) as Row[]
    ).map(toTask);
  }

  /**
   * 画面の一覧: タスクと、状態ごとの件数・プロジェクトごとの件数（開いているもの）・タグごとの件数。
   * 見直し・寝かせは、タスクの reviewAt・slept で端末が区切る
   */
  view(opts: { status?: TaskStatus[]; q?: string; project?: string | null; tag?: string | null; projects?: string[]; tags?: string[]; tagMode?: TagMode; sort?: TaskSort; hideDoneApprovals?: boolean; dueFrom?: string; dueTo?: string; doneFrom?: number }): AppTaskList {
    // 期日の範囲を指定したとき（カレンダー）は、その範囲のものを多めに返す。件数の集計は範囲に関係なく出す
    const tasks = this.list({ ...opts, limit: opts.dueFrom || opts.dueTo ? 500 : 300 });
    const { where, args } = this.filters({ q: opts.q, project: opts.project, tag: opts.tag, projects: opts.projects, tags: opts.tags, tagMode: opts.tagMode, hideDoneApprovals: opts.hideDoneApprovals });
    const rows = this.db
      .query(`SELECT t.status AS status, COUNT(*) AS n FROM tasks t LEFT JOIN memo_projects p ON p.id = t.project_id ${where.length ? `WHERE ${where.join(" AND ")}` : ""} GROUP BY t.status`)
      .all(...args) as { status: TaskStatus; n: number }[];
    const counts = Object.fromEntries(TASK_STATUSES.map((s) => [s, 0])) as Record<TaskStatus, number>;
    for (const r of rows) counts[r.status] = r.n;
    const projects = this.db
      .query(
        `SELECT p.name AS name, COUNT(*) AS count FROM tasks t JOIN memo_projects p ON p.id = t.project_id
         WHERE t.status = 'todo' GROUP BY p.id ORDER BY count DESC, name`,
      )
      .all() as { name: string; count: number }[];
    // タグの選び肢: 開いているタスクの、タグごとの件数
    const tags = this.db
      .query(`SELECT x.tag AS name, COUNT(*) AS count FROM task_tags x JOIN tasks t ON t.id = x.task_id WHERE t.status = 'todo' GROUP BY x.tag ORDER BY count DESC, name LIMIT 100`)
      .all() as { name: string; count: number }[];
    return { tasks, counts, projects, tags };
  }

  /**
   * Chat 画面の一覧: 連絡（Beeper・メール）のタスクを、媒体ごとに新しい順で。
   * 媒体は返信先（chat_ref）が先、無ければ元（source）。ネットワーク（Beeper の題の終わり）・メールのアカウントで絞れる。
   * 選び肢（networks・accounts）と件数は、返す上限（limit）に関係なく全件から数える
   */
  chatThreads(opts: { channel: ChatChannel; status?: "todo" | "done" | "all"; network?: string | null; account?: string | null; q?: string; limit?: number }): ChatThreads {
    const limit = Math.min(Math.max(opts.limit ?? 300, 1), 500);
    const other = opts.channel === "beeper" ? "mail" : "beeper";
    // 返信先があればそれ、無ければ元。もう一方の媒体の返信先が付いたものは入れない
    const rows = this.db
      .query(
        `SELECT t.id, t.title, t.status, t.source, t.source_key, t.chat_ref, COALESCE(t.event_at, t.arrived_at) AS ts FROM tasks t
         WHERE (t.chat_ref LIKE '${opts.channel}:%' OR (COALESCE(t.chat_ref, '') = '' AND t.source = '${opts.channel}'))
           AND NOT (COALESCE(t.chat_ref, '') LIKE '${other}:%')`,
      )
      .all() as { id: number; title: string; status: string; source: string; source_key: string | null; chat_ref: string | null; ts: number }[];
    const counts = { todo: 0, done: 0 };
    for (const r of rows) counts[r.status === "done" ? "done" : "todo"]++;
    const status = opts.status ?? "todo";
    const inStatus = rows.filter((r) => status === "all" || (status === "done" ? r.status === "done" : r.status !== "done"));
    const net = (r: (typeof rows)[number]) => (opts.channel === "beeper" ? beeperNetwork(r.title) : null);
    const acct = (r: (typeof rows)[number]) => (opts.channel === "mail" ? mailAccountOf({ source: r.source, sourceKey: r.source_key, chatRef: r.chat_ref }) : null);
    const tally = (f: (r: (typeof rows)[number]) => string | null) => {
      const m = new Map<string, number>();
      for (const r of inStatus) {
        const k = f(r);
        if (k) m.set(k, (m.get(k) ?? 0) + 1);
      }
      return [...m].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    };
    const needle = (opts.q ?? "").trim().toLowerCase().slice(0, 200);
    const hit = inStatus
      .filter((r) => (!opts.network || net(r) === opts.network) && (!opts.account || acct(r) === opts.account) && (!needle || r.title.toLowerCase().includes(needle)))
      .sort((a, b) => b.ts - a.ts || b.id - a.id);
    const ids = hit.slice(0, limit).map((r) => r.id);
    const full = new Map<number, Task>();
    if (ids.length) {
      const got = this.db
        .query(`SELECT t.*, p.name AS project, ${TAGS}, ${OPEN_CHILDREN} FROM tasks t LEFT JOIN memo_projects p ON p.id = t.project_id WHERE t.id IN (${ids.map(() => "?").join(",")})`)
        .all(...ids) as Row[];
      for (const r of got) full.set(r.id, toTask(r));
    }
    return {
      tasks: ids.map((id) => full.get(id)).filter((t): t is Task => !!t),
      total: hit.length,
      limit,
      counts,
      networks: tally(net),
      accounts: tally(acct),
    };
  }
}
