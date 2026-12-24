import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_TEAMS, type Team } from "../shared/types";
import { parseStaleRule } from "../shared/stale";

const env = (k: string, d = "") => process.env[k] ?? d;

export const config = {
  /** アプリで呼ぶときの持ち主の名前 */
  ownerName: env("INKVAULT_OWNER_NAME", "オーナー") as string,
  /** 設定の「このアプリについて」に出す: 開発者とリポジトリ */
  developer: env("INKVAULT_DEVELOPER"),
  repoUrl: env("INKVAULT_REPO_URL"),
  /** アプリの住所（初回の案内に出す） */
  publicUrl: env("INKVAULT_PUBLIC_URL"),
  port: Number(env("INKVAULT_PORT", "8790")),
  host: env("INKVAULT_HOST", "127.0.0.1"),
  dataDir: env("INKVAULT_DATA_DIR", join(homedir(), ".inkvault")),
  /** 通してよいログイン（Tailscale のログイン名） */
  allowedLogins: env("INKVAULT_ALLOWED_LOGINS").split(",").map((s) => s.trim()).filter(Boolean),
  /**
   * Tailscale の入口の unix ソケット（tailscale serve の転送先）。空なら開かない。
   * ここから来たリクエストだけ Tailscale-User-Login を信用する（ソケットは tailscaled とアプリしか開けない）
   */
  tailscaleSock: env("INKVAULT_TAILSCALE_SOCK"),
  /** VPS 自身の tailnet の住所（ここから来たものは通さない）。起動のとき `tailscale ip` で埋める。"*" は「分からない＝全部断る」 */
  tailscaleSelfIps: ["*"] as string[],
  /** 開発用: 認証を切る（127.0.0.1 からのアクセスだけ） */
  devNoAuth: env("INKVAULT_DEV_NO_AUTH") === "1",
  /** 外の送り手（自動デプロイ・inkvault-rootd）が知らせの受け口（/notify-relay）に付けるトークン */
  relayToken: env("INKVAULT_NOTIFY_TOKEN"),
  /** 既読にならないときの再通知の間隔（分）と回数 */
  renotifyMin: Number(env("INKVAULT_RENOTIFY_MIN", "15")),
  renotifyMax: Number(env("INKVAULT_RENOTIFY_MAX", "3")),
  /** 「あとで」で隠す時間（分） */
  snoozeMin: Number(env("INKVAULT_SNOOZE_MIN", "180")),
  /** エージェントの表示名（id → 名前）。MCP でつながったものの名前を、index.ts が Hub から引くように差し替える */
  nameOf: ((id: string) => id) as (id: string) => string,
  /** チーム。TeamStore が保存した内容に入れ替える */
  teams: [...DEFAULT_TEAMS] as Team[],
  /** タスクの番号の頭（TASK-123 の TASK） */
  taskRefPrefix: env("INKVAULT_TASK_PREFIX", "TASK"),
  /** タスクの滞留とみなす日数（最後に動いてから）。例: doing=1,todo=14,inbox=7（書かない状態は既定、0 で見ない） */
  staleRule: parseStaleRule(env("INKVAULT_STALE_DAYS")),
};

export type Config = typeof config;
