// vault の鍵の状態を出す単色アイコン。アイコンは Lucide（ISC ライセンス, https://lucide.dev）のパスをそのまま使う。
// 閉じた錠 = 鍵が閉じていて本文は読めない、開いた錠 = 開いている。E2EE の印は、vault の中にある時点で自明なので出さない。
const base = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, className: "flex-none" } as const;

export const LockIcon = ({ size = 14, open = false }: { size?: number; open?: boolean }) => (
  <svg width={size} height={size} {...base}>
    <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
    <path d={open ? "M7 11V7a5 5 0 0 1 9.9-1" : "M7 11V7a5 5 0 0 1 10 0v4"} />
  </svg>
);
