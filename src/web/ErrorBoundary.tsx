// ホワイトアウト（画面が真っ白で何も出ない）の対策。
// React は、描画中の例外を誰も受け止めないと画面全体を外す。とくに遅延読み込みの部品（lazy）の取得失敗
// （新しい版が出て古い /assets/ が消えた・電波が切れた）が、そのまま真っ白になっていた。
//  - 取得失敗（chunk）は、1回だけ自動で読み込み直す（直らなければ案内を出す。無限に繰り返さない）
//  - ほかの例外は、案内と「読み込み直す」を出す。直前のエラーは localStorage に残す（原因を後から読めるように）
import { Component, type ErrorInfo, type ReactNode } from "react";

export const LAST_ERROR_KEY = "inkvault-last-error";
const RELOAD_KEY = "inkvault-chunk-reload";
/** 自動の読み込み直しは、この間に1回まで（ms） */
const RELOAD_GAP = 60_000;

type Store = Pick<Storage, "getItem" | "setItem">;

/** 遅延読み込み・モジュール取得の失敗か（ブラウザごとにメッセージが違う） */
export function isChunkError(e: unknown): boolean {
  const msg = e instanceof Error ? `${e.name} ${e.message}` : String(e ?? "");
  return /ChunkLoadError|Loading chunk .* failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i.test(msg);
}

/** 自動で読み込み直してよいか。よければ時刻を記録する（直前に直したばかりなら、繰り返さない） */
export function shouldAutoReload(store: Store, now = Date.now()): boolean {
  try {
    const last = Number(store.getItem(RELOAD_KEY) ?? 0);
    if (Number.isFinite(last) && now - last < RELOAD_GAP) return false;
    store.setItem(RELOAD_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}

function remember(e: unknown, info?: string) {
  try {
    const err = e instanceof Error ? e : new Error(String(e));
    localStorage.setItem(LAST_ERROR_KEY, JSON.stringify({ at: new Date().toISOString(), name: err.name, message: err.message.slice(0, 500), stack: (err.stack ?? "").slice(0, 1500), info: (info ?? "").slice(0, 800) }));
  } catch {
    // 残せなくても、案内は出す
  }
}

/** 取得失敗なら自動で1回だけ読み込み直す。やったら true */
export function reloadOnChunkError(e: unknown): boolean {
  if (!isChunkError(e)) return false;
  remember(e, "chunk");
  try {
    if (!shouldAutoReload(sessionStorage)) return false;
    location.reload();
    return true;
  } catch {
    return false;
  }
}

/** window の取りこぼし（Vite のプリロード失敗・await されなかった取得失敗）も同じ扱いにする */
export function watchChunkErrors() {
  addEventListener("vite:preloadError", (ev) => {
    if (reloadOnChunkError((ev as Event & { payload?: unknown }).payload)) ev.preventDefault();
  });
  window.addEventListener("unhandledrejection", (ev: PromiseRejectionEvent) => void reloadOnChunkError(ev.reason));
}

export function Fallback({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const chunk = isChunkError(error);
  return (
    <div role="alert" className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-ground px-6 text-center text-ink">
      <div className="text-[15px] font-semibold">{chunk ? "画面の読み込みに失敗しました" : "表示でエラーが起きました"}</div>
      <div className="max-w-sm text-[12.5px] leading-relaxed text-mute">{chunk ? "新しい版が出たか、電波が切れたようです。読み込み直すと直ります。" : "書きかけは残っています。読み込み直してください。続くときは、この画面の内容を教えてください。"}</div>
      <button onClick={onRetry} className="min-h-11 rounded-full bg-ink px-6 text-[14px] font-semibold text-paper">
        読み込み直す
      </button>
      <details className="max-w-sm text-left text-[11px] text-mute">
        <summary className="cursor-pointer text-center">詳しい内容</summary>
        <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-chip p-2 font-mono">{error instanceof Error ? `${error.name}: ${error.message}` : String(error)}</pre>
      </details>
    </div>
  );
}

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? new Error("unknown") };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    if (reloadOnChunkError(error)) return;
    remember(error, info.componentStack ?? "");
  }

  render() {
    if (this.state.error === null) return this.props.children;
    return <Fallback error={this.state.error} onRetry={() => location.reload()} />;
  }
}
