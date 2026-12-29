// 返信の下書き。エージェントが MCP（reply_draft）で入れた案や、オーナーが書きかけた文を、タスクごとに1つだけ持つ。
// 下書きは「入力欄に入っている文」にすぎない。送る道（routes/beeper.ts）は画面用ルートだけで、エージェントは送れない。
import type { Database } from "bun:sqlite";

export interface ReplyDraft {
  text: string;
  /** 最後に書いた人（app・hermes/<id> など） */
  author: string;
  updatedAt: number;
}

export const MAX_DRAFT = 4000;

export class ReplyDrafts {
  constructor(private db: Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS task_reply_drafts (
        task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        author TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  get(taskId: number): ReplyDraft | null {
    const r = this.db.query("SELECT text, author, updated_at FROM task_reply_drafts WHERE task_id = ?").get(taskId) as { text: string; author: string; updated_at: number } | null;
    return r ? { text: r.text, author: r.author, updatedAt: r.updated_at } : null;
  }

  /** 書く。空の文は下書きを消す。返すのは、いまの下書き（無ければ null） */
  set(taskId: number, text: string, author: string, now = Date.now()): ReplyDraft | null {
    const t = text.replace(/\r\n/g, "\n");
    if (!t.trim()) {
      this.clear(taskId);
      return null;
    }
    if (t.length > MAX_DRAFT) throw new Error(`下書きは ${MAX_DRAFT} 字まで`);
    this.db
      .query("INSERT INTO task_reply_drafts (task_id, text, author, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET text = excluded.text, author = excluded.author, updated_at = excluded.updated_at")
      .run(taskId, t, author, now);
    return { text: t, author, updatedAt: now };
  }

  clear(taskId: number): void {
    this.db.query("DELETE FROM task_reply_drafts WHERE task_id = ?").run(taskId);
  }
}
