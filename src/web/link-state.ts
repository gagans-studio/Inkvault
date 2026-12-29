// APK の通知のつなぎ（Tailscale 越し）の状態。APK の中でだけ分かる（InkvaultNative.linkDownSeconds）。ブラウザでは常に「問題なし」。
import { useEffect, useState } from "react";

/** 切れてからこの秒数たったら、上のバーに出す（一瞬の切れ目で点滅させない） */
export const LINK_SHOW_AFTER_S = 20;

type Native = { linkDownSeconds?: () => number };

/** 切れてからの秒数（0＝つながっている・分からない） */
export function readLinkDown(native: Native | undefined): number {
  try {
    const n = native?.linkDownSeconds?.();
    return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

/** 「通知: 切断中」を出すか */
export const linkDownShown = (seconds: number) => seconds >= LINK_SHOW_AFTER_S;

/** 5秒ごとに APK に聞く。切断中なら true */
export function useLinkDown(): boolean {
  const [down, setDown] = useState(false);
  useEffect(() => {
    const native = (window as unknown as { InkvaultNative?: Native }).InkvaultNative;
    if (!native?.linkDownSeconds) return;
    const tick = () => setDown(linkDownShown(readLinkDown(native)));
    tick();
    const t = setInterval(tick, 5000);
    return () => clearInterval(t);
  }, []);
  return down;
}
