// 読み込みの失敗の知らせ。赤字を出すだけで止めず、動きをつけて「いま何をしているか」を見せ、一定の間隔で自動で読み直す。
// 間隔は最初が短く、失敗するたびに長くなる（auto-retry.ts）。「今すぐ」で待たずに読み直せる。
// 画面を見ていない間（裏に回っている間）は読み直さず、戻ってきたら数え直さず続きから。動かすのは transform と opacity だけ。
import { useCallback, useEffect, useRef, useState } from "react";
import { friendlyError, retryDelay } from "./auto-retry";

/**
 * error: 失敗の文。onRetry: 読み直す関数（終わりを待てるように Promise を返すとよい。成功して error が消えたらこの部品ごと消える）。
 * 読み直しの成否は、呼び出し側が error を消す／変えることで伝わる。
 */
export function LoadError({ error, onRetry, className = "" }: { error: string; onRetry: () => unknown; className?: string }) {
  const attempt = useRef(0);
  const [left, setLeft] = useState(() => retryDelay(0));
  const [total, setTotal] = useState(() => retryDelay(0));
  const [busy, setBusy] = useState(false);
  const retry = useRef(onRetry);
  retry.current = onRetry;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const run = useCallback(async () => {
    setBusy(true);
    const t0 = Date.now();
    try {
      await retry.current();
    } catch {
      // 失敗は、呼び出し側が error に入れる
    }
    // 速すぎて動きが見えないのを避ける（最低 0.8 秒は「読み直し中」を見せる）
    await new Promise((r) => setTimeout(r, Math.max(0, 800 - (Date.now() - t0))));
    if (!alive.current) return;
    attempt.current += 1;
    const d = retryDelay(attempt.current);
    setTotal(d);
    setLeft(d);
    setBusy(false);
  }, []);

  // 1 秒ごとに数える。0 になったら読み直す。裏に回っている間は数えない
  useEffect(() => {
    if (busy) return;
    const t = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      setLeft((l) => l - 1);
    }, 1000);
    return () => clearInterval(t);
  }, [busy]);
  useEffect(() => {
    if (!busy && left <= 0) void run();
  }, [left, busy, run]);

  const f = friendlyError(error);
  return (
    <div role="alert" className={`gh-retry relative overflow-hidden rounded-lg bg-orange-soft px-3 py-2.5 text-xs text-orange-ink ${className}`}>
      <div className="flex items-center gap-2.5">
        <span className={`gh-retry-dot flex-none ${busy ? "gh-retry-busy" : ""}`} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{f.title}</div>
          <div className="break-words opacity-80">{f.detail}</div>
          <div className="mt-0.5 tabular-nums opacity-80" aria-live="polite">{busy ? "読み直しています…" : `${Math.max(left, 0)} 秒後に自動で読み直します`}</div>
        </div>
        <button type="button" onClick={() => void run()} disabled={busy} className="flex-none rounded-full border border-current px-3 py-1 text-[11.5px] font-semibold disabled:opacity-40">今すぐ</button>
      </div>
      {/* 次の読み直しまでの残り。右から縮む（transform のみ） */}
      <span key={`${attempt.current}:${busy}`} className="gh-retry-bar absolute inset-x-0 bottom-0 h-0.5" style={{ animationDuration: busy ? "0s" : `${total}s` }} aria-hidden="true" />
    </div>
  );
}
