// ルートの部品が受け取るもの
import type { Hono } from "hono";
import type { HabitStore } from "../habits";
import type { WebPush } from "../webpush";
import type { AgentTokenStore } from "../agent-tokens";
import type { OAuthStore } from "../oauth";
import type { agentGuard } from "./agent";
import type { Config } from "../config";
import type { Hub } from "../hub";
import type { MemoStore } from "../memos";
import type { NotifyFeed } from "../notify-feed";
import type { ProjectStore } from "../projects";
import type { ShareStore } from "../share";
import type { Store } from "../store";
import type { TaskStore } from "../tasks";
import type { TaskChat } from "../task-chat";
import type { BeeperClient } from "../beeper";
import type { MailClient } from "../mail";
import type { BrowserSessions } from "../browser";
import type { ReplyDrafts } from "../replies";
import type { ServiceStatus } from "../service-status";
import type { AttachmentStore } from "../attachments";

/** アプリにつなぐ部品。無いものは、その機能だけ使えない */
export interface AppServices {
  shares?: ShareStore;
  memos?: MemoStore;
  /** E2EE の金庫（本文は端末で暗号化）。エージェントには見えない */
  vault?: MemoStore;
  tasks?: TaskStore;
  /** タスクごとのエージェントとの会話（Hermes の API サーバーにつなぐ） */
  chat?: TaskChat;
  /** Beeper への返信（読む・送る）。コマンドが設定されていなければ無し */
  beeper?: BeeperClient;
  mail?: MailClient;
  /** エージェントが開いたブラウザ（タスクごとに最大1つ）。コマンドが設定されていなければ無し */
  browser?: BrowserSessions;
  /** 返信の下書き（エージェントの案・書きかけ） */
  replies?: ReplyDrafts;
  projects?: ProjectStore;
  habits?: HabitStore;
  webPush?: WebPush;
  feed?: NotifyFeed;
  /** 添付の写真 */
  attachments?: AttachmentStore;
  /** つなぎ先（メール・Beeper・エージェント）の様子 */
  status?: ServiceStatus;
  /** エージェントの書き込み（MCP の窓口が使う）。op・引数・書き手の名前 */
  agentRun?: (op: string, args: Record<string, unknown>, author: string) => unknown | Promise<unknown>;
}

export interface RouteContext extends AppServices {
  app: Hono;
  cfg: Config;
  hub: Hub;
  /** エージェント用の鍵の照合（MCP。失敗の数を数える） */
  agentGuard: ReturnType<typeof agentGuard>;
  /** 設定画面で発行・失効するエージェントのトークン */
  agentTokens: AgentTokenStore;
  /** MCP の OAuth（クライアントの登録・許可コード） */
  oauth: OAuthStore;
  store: Store;
}
