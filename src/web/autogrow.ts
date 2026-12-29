// 入力欄を、書いた行数（折り返しを含む）に合わせて伸ばす。最大の行数までで、それを超えたら中でスクロール。
import { useLayoutEffect, type RefObject } from "react";

/** 内容の高さ（scroll）を、最小〜最大の行数の高さに収める。line＝1行の高さ、extra＝上下の余白と枠線の合計（px） */
export function fitHeight(scroll: number, line: number, extra: number, minRows: number, maxRows: number): { height: number; scroll: boolean } {
  const lo = line * minRows + extra;
  const hi = line * maxRows + extra;
  return { height: Math.round(Math.min(Math.max(scroll, lo), hi)), scroll: scroll > hi + 0.5 };
}

export function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string, minRows: number, maxRows: number) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const cs = getComputedStyle(el);
    const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const border = el.offsetHeight - el.clientHeight;
    el.style.height = "auto"; // いったん縮めて、内容の高さを測り直す
    const r = fitHeight(el.scrollHeight + border, line, pad + border, minRows, maxRows);
    el.style.height = `${r.height}px`;
    el.style.overflowY = r.scroll ? "auto" : "hidden";
  }, [ref, value, minRows, maxRows]);
}
