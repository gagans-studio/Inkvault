// 定期報告（cron などの見回りの結果）。エージェントが投稿し、オーナーが画面で1枚ずつ読んで既読にする。
// 書き手の名前は窓口（トークン・受け渡しフォルダの持ち主）で決まる。silent（報告なし）も「動いた記録」として残し、未読には数えない。
import type { Database } from "bun:sqlite";
import type { CronJobStat, CronReport, CronReportStatus, CronReportSummary } from "../shared/types";

export class CronReportError extends Error {
  constructor(
    message: string,
    public status: 400 | 404 = 400,
  ) {
    super(message);
  }
}

export const CRON_STATUSES: CronReportStatus[] = ["ok", "warn", "fail", "silent"];
const MAX_BODY = 200_000;
const JOB_RE = /^[^\n\r]{1,80}$/;

interface Row {
  id: number;
  job: string;
  title: string;
  body: string;
  status: CronReportStatus;
  author: string;
  run_at: number;
  created_at: number;
  read_at: number | null;
}

const excerpt = (body: string) => body.replace(/[#>*`_\-|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);

export class CronReportStore {
  constructor(private db: Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS cron_reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        status TEXT NOT NULL,
        author TEXT NOT NULL,
        run_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        read_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS cron_reports_job ON cron_reports(job, run_at);
      CREATE INDEX IF NOT EXISTS cron_reports_unread ON cron_reports(read_at, run_at);
    `);
  }

  private summary(r: Row): CronReportSummary {
    return { id: r.id, job: r.job, title: r.title, status: r.status, author: r.author, runAt: r.run_at, readAt: r.read_at, excerpt: excerpt(r.body) };
  }

  /** 投稿する。job はジョブの名前（同じ名前の投稿が1つの流れになる）。silent は最初から既読 */
  add(input: { job?: unknown; title?: unknown; body?: unknown; status?: unknown; runAt?: unknown }, author: string, now = Date.now()): CronReportSummary {
    const job = typeof input.job === "string" ? input.job.trim() : "";
    if (!JOB_RE.test(job)) throw new CronReportError("job（ジョブの名前）が要る（80字まで）");
    const body = typeof input.body === "string" ? input.body : "";
    if (body.length > MAX_BODY) throw new CronReportError("本文が大きすぎる（20万字まで）");
    const status: CronReportStatus = CRON_STATUSES.includes(input.status as CronReportStatus) ? (input.status as CronReportStatus) : "ok";
    const firstLine = body.split("\n").find((l) => l.trim())?.replace(/^#+\s*/, "").trim() ?? "";
    const title = (typeof input.title === "string" && input.title.trim() ? input.title.trim() : firstLine || job).slice(0, 200);
    const runAt = typeof input.runAt === "number" && Number.isFinite(input.runAt) && input.runAt > 0 && input.runAt <= now + 86_400_000 ? Math.floor(input.runAt) : now;
    const r = this.db
      .query("INSERT INTO cron_reports (job, title, body, status, author, run_at, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *")
      .get(job, title, body, status, author, runAt, now, status === "silent" ? now : null) as Row;
    return this.summary(r);
  }

  get(id: number): CronReport {
    const r = this.db.query("SELECT * FROM cron_reports WHERE id = ?").get(id) as Row | null;
    if (!r) throw new CronReportError("この報告は無い", 404);
    return { ...this.summary(r), body: r.body };
  }

  /** 新しい順。unread=true なら未読だけ。before は run_at の上限（続きを読むとき） */
  list(q: { job?: string; author?: string; status?: string; unread?: boolean; limit?: number; before?: number } = {}): CronReportSummary[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (q.job) (where.push("job = ?"), args.push(q.job));
    if (q.author) (where.push("author = ?"), args.push(q.author));
    if (q.status && CRON_STATUSES.includes(q.status as CronReportStatus)) (where.push("status = ?"), args.push(q.status));
    if (q.unread) where.push("read_at IS NULL");
    if (q.before) (where.push("run_at < ?"), args.push(q.before));
    const limit = Math.min(Math.max(Math.floor(q.limit ?? 50), 1), 200);
    const rows = this.db
      .query(`SELECT * FROM cron_reports ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY run_at DESC, id DESC LIMIT ?`)
      .all(...args, limit) as Row[];
    return rows.map((r) => this.summary(r));
  }

  markRead(id: number, now = Date.now()): CronReport {
    this.get(id);
    this.db.query("UPDATE cron_reports SET read_at = COALESCE(read_at, ?) WHERE id = ?").run(now, id);
    return this.get(id);
  }

  markUnread(id: number): CronReport {
    this.get(id);
    this.db.query("UPDATE cron_reports SET read_at = NULL WHERE id = ?").run(id);
    return this.get(id);
  }

  /** まとめて既読（job を渡すとそのジョブだけ）。既読にした件数を返す */
  markAllRead(job?: string, now = Date.now()): number {
    const r = job
      ? this.db.query("UPDATE cron_reports SET read_at = ? WHERE read_at IS NULL AND job = ?").run(now, job)
      : this.db.query("UPDATE cron_reports SET read_at = ? WHERE read_at IS NULL").run(now);
    return r.changes;
  }

  unreadCount(): number {
    return (this.db.query("SELECT COUNT(*) AS n FROM cron_reports WHERE read_at IS NULL").get() as { n: number }).n;
  }

  /** ジョブごとの様子。最後に動いた時刻・状態・未読数・オーナーが最後に読んだ時刻 */
  jobs(): CronJobStat[] {
    const rows = this.db
      .query(
        `SELECT job,
                COUNT(*) AS total,
                SUM(CASE WHEN read_at IS NULL THEN 1 ELSE 0 END) AS unread,
                MAX(run_at) AS last_at,
                MAX(read_at) AS last_read_at,
                SUM(CASE WHEN status IN ('warn','fail') AND read_at IS NULL THEN 1 ELSE 0 END) AS alerts
           FROM cron_reports GROUP BY job ORDER BY last_at DESC`,
      )
      .all() as { job: string; total: number; unread: number; last_at: number; last_read_at: number | null; alerts: number }[];
    return rows.map((r) => {
      const last = this.db.query("SELECT status, author FROM cron_reports WHERE job = ? ORDER BY run_at DESC, id DESC LIMIT 1").get(r.job) as { status: CronReportStatus; author: string };
      return { job: r.job, author: last.author, lastStatus: last.status, lastAt: r.last_at, lastReadAt: r.last_read_at, total: r.total, unread: r.unread, alerts: r.alerts };
    });
  }
}
