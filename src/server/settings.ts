// アプリの設定（キーと値）
import type { Database } from "bun:sqlite";

/** アプリの設定（持ち主の呼び名など）。無ければ env の値を使う */
export class AppSettings {
  constructor(private db: Database) {
    db.exec("CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  }

  get(key: string): string | null {
    return (this.db.query("SELECT value FROM app_settings WHERE key = ?").get(key) as { value: string } | null)?.value ?? null;
  }

  set(key: string, value: string) {
    this.db.query("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }
}
