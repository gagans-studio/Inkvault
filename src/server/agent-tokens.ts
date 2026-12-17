// エージェントが HTTP・MCP で書くときの鍵（トークン）。設定画面で発行・失効する。
// 保存するのは SHA-256 だけ。トークン本体は発行した一度だけ画面に出る（あとからは見られない）。
import { createHash, randomBytes } from "node:crypto";
import type { Database } from "bun:sqlite";

export const TOKEN_NAME_RE = /^[A-Za-z0-9._-]{1,40}$/;
export const MAX_TOKENS = 30;
const TOUCH_MS = 60_000;

export interface AgentTokenRow {
  id: number;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export class AgentTokenError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export const hashToken = (token: string) => createHash("sha256").update(token).digest();

export class AgentTokenStore {
  constructor(private db: Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS agent_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        hash TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        revoked_at INTEGER
      )
    `);
  }

  /** 発行する。トークン本体はここで返すだけで、残さない */
  create(name: string, now = Date.now()): AgentTokenRow & { token: string } {
    const n = name.trim();
    if (!TOKEN_NAME_RE.test(n)) throw new AgentTokenError("名前は英数字・. _ - の 40 字まで");
    if (this.list().length >= MAX_TOKENS) throw new AgentTokenError(`トークンは ${MAX_TOKENS} 個まで`);
    if (this.list().some((t) => t.name === n)) throw new AgentTokenError("その名前はもう使っている");
    const token = `ivk_${randomBytes(32).toString("hex")}`;
    const r = this.db.query("INSERT INTO agent_tokens (name, hash, created_at) VALUES (?, ?, ?)").run(n, hashToken(token).toString("hex"), now);
    return { id: Number(r.lastInsertRowid), name: n, createdAt: now, lastUsedAt: null, token };
  }

  list(): AgentTokenRow[] {
    const rows = this.db.query("SELECT id, name, created_at, last_used_at FROM agent_tokens WHERE revoked_at IS NULL ORDER BY id").all() as { id: number; name: string; created_at: number; last_used_at: number | null }[];
    return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at }));
  }

  /** 失効させる。以後そのトークンは通らない */
  revoke(id: number, now = Date.now()): boolean {
    return this.db.query("UPDATE agent_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(now, id).changes > 0;
  }

  /** 照合用: 有効なトークンのハッシュ */
  active(): { id: number; name: string; hash: Buffer }[] {
    const rows = this.db.query("SELECT id, name, hash FROM agent_tokens WHERE revoked_at IS NULL").all() as { id: number; name: string; hash: string }[];
    return rows.map((r) => ({ id: r.id, name: r.name, hash: Buffer.from(r.hash, "hex") }));
  }

  /** 最後に使った時刻（1分に1回まで書く） */
  touch(id: number, now = Date.now()) {
    this.db.query("UPDATE agent_tokens SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)").run(now, id, now - TOUCH_MS);
  }
}
