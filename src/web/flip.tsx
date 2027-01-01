// 一覧の行が、区切りの間（AI working → Unread → Unreply → 日付の区切り …）を移るとき、ぬるっと動いて見せる（FLIP）。
// 描き直すたびに、data-flip の付いた行の位置を前回と比べ、動いた行は「前の位置から今の位置へ」滑らせる。
// 区切りが違うと、同じタスクでも別の場所に作り直されるが、タスクの番号で前の位置を引くので、つながって動く。
// 新しく現れた行は、上から軽く降りてくる。動きを減らす設定のときは何もしない。
import { type ReactNode, useLayoutEffect, useRef } from "react";

const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";

export function FlipRoot({ className, children }: { className?: string; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  /** 前回の、行ごとの位置（この枠の上端から。スクロールしても変わらない） */
  const prev = useRef<Map<string, number>>(new Map());
  // 描き直しのたびに動かす（依存を付けない）
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    // 動いている最中の行は終わらせてから測る（動きの途中の位置を、本当の位置と取り違えない）
    const rows = [...el.querySelectorAll<HTMLElement>("[data-flip]")];
    for (const r of rows) for (const a of r.getAnimations()) a.finish();
    const base = el.getBoundingClientRect().top - el.scrollTop;
    const now = new Map<string, number>();
    const fresh: HTMLElement[] = [];
    for (const r of rows) {
      // 畳んだ区切り（Done today）の中など、表示されていない行は数えない
      if (!r.offsetHeight) continue;
      const id = r.dataset.flip!;
      const top = r.getBoundingClientRect().top - base;
      now.set(id, top);
      if (reduce || prev.current.size === 0) continue;
      const was = prev.current.get(id);
      if (was === undefined) fresh.push(r);
      else if (Math.abs(was - top) > 2) r.animate([{ transform: `translateY(${was - top}px)` }, { transform: "none" }], { duration: 340, easing: EASE });
    }
    // 一覧がまるごと替わったとき（絞り込み・ページ移動）に全部が降りてこないよう、少しのときだけ
    if (fresh.length <= 8) for (const r of fresh) r.animate([{ opacity: 0, transform: "translateY(-10px)" }, { opacity: 1, transform: "none" }], { duration: 280, easing: EASE });
    prev.current = now;
  });
  return (
    <div ref={root} className={className}>
      {children}
    </div>
  );
}
