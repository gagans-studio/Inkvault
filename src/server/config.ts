import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_TEAMS, type Team } from "../shared/types";

const env = (k: string, d = "") => process.env[k] ?? d;

/** INKVAULT_HERMES_KEY_REKI=… → { reki: "…" }（名前は小文字。空の値は入れない） */
/** 取り込みの間隔（秒）。秒の指定（INKVAULT_BEEPER_INTAKE_SEC）が先、無ければ分の指定（_MIN）、どちらも無ければ 300 秒。10〜3600 に収める */
export function intakeIntervalSec(sec: string | undefined, min: string | undefined): number {
  const s = Number(sec);
  const m = Number(min);
  const v = s > 0 ? s : m > 0 ? m * 60 : 300;
  return Math.min(Math.max(Math.round(v), 10), 3600);
}

/** 間隔の表示（「15 秒」「5 分」） */
export function intervalLabel(sec: number): string {
  return sec % 60 === 0 ? `${sec / 60} 分` : `${sec} 秒`;
}

export function hermesKeysFrom(e: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(e)) {
    const m = k.match(/^INKVAULT_HERMES_KEY_([A-Za-z0-9_]{1,32})$/);
    if (m && v?.trim()) out[m[1].toLowerCase()] = v.trim();
  }
  return out;
}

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
  /** 外の送り手（自動デプロイ）が知らせの受け口（/notify-relay）に付けるトークン */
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
  /** タスクごとのエージェントとの会話（Hermes の API サーバー）。鍵が空なら使えない */
  hermesUrl: env("INKVAULT_HERMES_URL", "http://127.0.0.1:8642"),
  hermesKey: env("INKVAULT_HERMES_KEY"),
  /** 名前を付けずに呼ぶエージェント（Hermes の default プロファイル）。ほかは /p/<名前> */
  hermesDefaultAgent: env("INKVAULT_HERMES_DEFAULT_AGENT", "mica"),
  /** 名前つきのエージェントの鍵。INKVAULT_HERMES_KEY_<名前>（Hermes は名前つきのプロファイルに、そのプロファイル自身の API_SERVER_KEY を求める） */
  hermesKeys: hermesKeysFrom(process.env),
  /** Beeper に返信するコマンド（例: `sudo -n -u beeperbroker /usr/local/bin/inkvault-beeper`）。空なら返信欄は使えない */
  beeperCmd: env("INKVAULT_BEEPER_CMD"),
  /** Beeper の未読を、見回りを待たずにタスクにする（beeperCmd が要る）。1/on/true で有効。既定は無効 */
  beeperIntake: ["1", "on", "true"].includes(env("INKVAULT_BEEPER_INTAKE").trim().toLowerCase()),
  /** 取り込みの間隔（秒）。10〜3600、既定300。INKVAULT_BEEPER_INTAKE_SEC が先、無ければ従来の INKVAULT_BEEPER_INTAKE_MIN（分） */
  beeperIntakeSec: intakeIntervalSec(process.env.INKVAULT_BEEPER_INTAKE_SEC, process.env.INKVAULT_BEEPER_INTAKE_MIN),
  /** メールに返信するコマンド（例: `sudo -n -u mailbroker /usr/local/bin/inkvault-mail`）。空なら、メールの返信欄は使えない */
  mailCmd: env("INKVAULT_MAIL_CMD"),
  /** メールの未読を、見回りを待たずにタスクにする（mailCmd が要る）。取り込むアカウント名をカンマ区切りで（例 `personal`）。空なら無効。業務のアカウントを入れるかは運用で決める */
  mailIntakeAccounts: env("INKVAULT_MAIL_INTAKE_ACCOUNTS").split(",").map((s) => s.trim()).filter((s) => /^[a-z][a-z0-9_-]{0,31}$/.test(s)),
  /** メールの取り込みの間隔（分）。1〜60 */
  mailIntakeMin: Math.min(Math.max(Number(env("INKVAULT_MAIL_INTAKE_MIN", "5")) || 5, 1), 60),
  /** ブラウザカードの窓口コマンド（例: `sudo -n -u browserbroker /usr/local/bin/inkvault-browser`）。空ならブラウザカードは使えない */
  browserCmd: env("INKVAULT_BROWSER_CMD"),
  /** 1回の返事を待つ上限（分）・同時に動かせる数 */
  chatMaxMin: Number(env("INKVAULT_CHAT_MAX_MIN", "15")),
  chatMaxRuns: Number(env("INKVAULT_CHAT_MAX_RUNS", "4")),
  /** タスクの番号の頭（TASK-123 の TASK） */
  taskRefPrefix: env("INKVAULT_TASK_PREFIX", "TASK"),
};

export type Config = typeof config;
