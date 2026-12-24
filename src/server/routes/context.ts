// ルートの部品が受け取るもの
import type { Hono } from "hono";
import type { CronReportStore } from "../cron-reports";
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

/** アプリにつなぐ部品。無いものは、その機能だけ使えない */
export interface AppServices {
  shares?: ShareStore;
  memos?: MemoStore;
  /** E2EE の金庫（本文は端末で暗号化）。エージェントには見えない */
  vault?: MemoStore;
  tasks?: TaskStore;
  projects?: ProjectStore;
  habits?: HabitStore;
  cronReports?: CronReportStore;
  webPush?: WebPush;
  feed?: NotifyFeed;
  /** エージェントの書き込み（受け渡しフォルダと HTTP の窓口が共通で使う）。op・引数・書き手の名前 */
  agentRun?: (op: string, args: Record<string, unknown>, author: string) => unknown;
}

export interface RouteContext extends AppServices {
  app: Hono;
  cfg: Config;
  hub: Hub;
  /** エージェント用の鍵の照合（HTTP の窓口と MCP で、失敗の数を共有する） */
  agentGuard: ReturnType<typeof agentGuard>;
  /** 設定画面で発行・失効するエージェントのトークン */
  agentTokens: AgentTokenStore;
  /** MCP の OAuth（クライアントの登録・許可コード） */
  oauth: OAuthStore;
  store: Store;
}
