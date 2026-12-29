// 読み込み中の見せ方。画面全体は細いリングが回る Loader、一覧はスケルトン。文字の「読み込み中…」は出さない。
// 動かすのは transform と opacity だけ（毎フレームの再描画・ぼかしは使わない）。動きを減らす設定では、回さずに弧を止めて見せる。
// 起動画面（src/web/index.html・apk/www/index.html）も同じ絵（リング＋しずく）にそろえてある。

/** リングとしずく。色はネオンの黄、明るい地では黒い縁を一段下に敷いて輪郭を立てる（styles.css の .gh-ring-*） */
export function RingMark({ size = 56 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="gh-ring">
      <circle cx="32" cy="32" r="26" fill="none" strokeWidth="4" className="gh-ring-track" />
      <g className="gh-ring-spin">
        <circle cx="32" cy="32" r="26" fill="none" strokeWidth="8" strokeLinecap="round" strokeDasharray="38 126" className="gh-ring-edge" />
        <circle cx="32" cy="32" r="26" fill="none" strokeWidth="4.5" strokeLinecap="round" strokeDasharray="38 126" className="gh-ring-arc" />
      </g>
      <g className="gh-ring-drop">
        <path d="M32 19C32 19 24 28.5 24 35.5a8 8 0 0 0 16 0C40 28.5 32 19 32 19Z" className="gh-ring-edge-fill" />
        <path d="M32 21.5C32 21.5 26 29.2 26 35.5a6 6 0 0 0 12 0C38 29.2 32 21.5 32 21.5Z" className="gh-ring-drop-fill" />
      </g>
    </svg>
  );
}

/** 画面（または画面の一部）を丸ごと待つとき */
export function Loader({ label = "読み込み中" }: { label?: string }) {
  return (
    <div className="flex h-full items-center justify-center" role="status" aria-label={label}>
      <RingMark />
    </div>
  );
}

export function Skeleton({ rows = 3, className = "" }: { rows?: number; className?: string }) {
  return (
    <div className={`flex flex-col gap-2.5 px-4 py-3 ${className}`} role="status" aria-label="読み込み中">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="gh-skel h-4 rounded-md" style={{ width: `${92 - i * 14}%` }} />
      ))}
    </div>
  );
}
