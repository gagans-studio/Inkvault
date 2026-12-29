/**
 * スマホでソフトウェアキーボードが開いている間、<html data-kbd> を付ける。
 * 画面の高さを確保するため、チャット画面の上のカードと下のバーが `.kbd-fold` で畳まれる（styles.css）。
 * 判定: 文字を打つ欄にフォーカスがあり、かつ表示領域がキーボードを出す前より 120px 以上縮んでいる。
 * 外付けキーボードやデスクトップでは領域が縮まないので反応しない。
 *
 * もうひとつ、キーボードが開いている間は画面全体の高さ（--app-h）と上端のずれ（--app-y）を、見えている領域（visualViewport）に合わせる。
 * Chrome（interactive-widget=resizes-content）は dvh が縮むが、iOS Safari のホーム画面アプリや一部の WebView は縮まず、
 * 入力欄がキーボードの下に隠れる。タスク・メモ・Vault の入力欄は全部 App.tsx の同じ枠の中なので、ここ1か所で追従する。
 * 打っている欄がキーボードに隠れないよう、領域が変わるたびに欄を見える位置までスクロールする。
 */

/** キーボードが開いている間だけ、見えている領域に枠を合わせる値。閉じている間は null（CSS の既定 100dvh に任せる） */
export function appFrame(open: boolean, vv: { height: number; offsetTop: number }): { h: string; y: string } | null {
  if (!open) return null;
  return { h: `${Math.round(vv.height)}px`, y: `${Math.round(vv.offsetTop)}px` };
}
export function startKeyboardWatch() {
  const vv = window.visualViewport;
  if (!vv) return;
  let base = Math.max(innerHeight, vv.height);
  const editing = () => {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement)) return false;
    if (el.isContentEditable) return true;
    if (el instanceof HTMLTextAreaElement) return !el.readOnly;
    if (el instanceof HTMLInputElement) return !el.readOnly && /^(text|search|email|url|tel|password|number|)$/.test(el.type);
    return false;
  };
  const update = () => {
    const focused = editing();
    // 何も打っていない間の高さを「キーボード無し」の高さとして覚える（向きの変更にも追従する）
    if (!focused) base = vv.height;
    else base = Math.max(base, vv.height);
    const open = focused && base - vv.height > 120;
    const root = document.documentElement;
    root.toggleAttribute("data-kbd", open);
    const f = appFrame(open, vv);
    if (f) {
      root.style.setProperty("--app-h", f.h);
      root.style.setProperty("--app-y", f.y);
      // 枠を縮めたあと、打っている欄が見える位置に来るまで寄せる（次のフレームで、レイアウトが済んでから）
      requestAnimationFrame(() => {
        const el = document.activeElement;
        if (el instanceof HTMLElement && editing()) el.scrollIntoView({ block: "nearest", inline: "nearest" });
      });
    } else {
      root.style.removeProperty("--app-h");
      root.style.removeProperty("--app-y");
    }
  };
  vv.addEventListener("resize", update);
  // iOS は、キーボードを出すと見える領域ごと上へずれる（offsetTop）。ずれに枠を合わせて追う
  vv.addEventListener("scroll", update);
  addEventListener("focusin", update);
  // 欄から欄へ移るときに一瞬閉じないよう、focusout は次のフレームで見る
  addEventListener("focusout", () => requestAnimationFrame(update));
  // アプリを離れて戻ったとき: 裏にいる間に領域の値が古くなる（縮んだ高さが残る）。戻ったら測り直す（何度か、落ち着くまで）
  const settleLater = () => {
    if (document.visibilityState !== "visible") return;
    base = vv.height;
    for (const ms of [0, 150, 500]) setTimeout(update, ms);
  };
  document.addEventListener("visibilitychange", settleLater);
  addEventListener("pageshow", settleLater);
  addEventListener("orientationchange", () => {
    base = 0;
    setTimeout(update, 300);
  });
}
