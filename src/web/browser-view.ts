// ブラウザカードの画面側の計算（タップの位置を、ブラウザの画面の座標へ直す）
export const VIEW = { width: 540, height: 900 };

/** 枠（rect）の中に、縦横比を保って収めた（object-contain）画像の実際の位置と大きさ */
export function containedRect(rect: { left: number; top: number; width: number; height: number }, view: { width: number; height: number } = VIEW) {
  const scale = Math.min(rect.width / view.width, rect.height / view.height);
  const w = view.width * scale;
  const h = view.height * scale;
  return { left: rect.left + (rect.width - w) / 2, top: rect.top + (rect.height - h) / 2, width: w, height: h };
}

/** 画像の枠の上でのタップ（rect＝枠の位置と大きさ。画像は枠に収めて中央）を、ブラウザの座標へ。余白・範囲外は null */
export function toViewPoint(clientX: number, clientY: number, frame: { left: number; top: number; width: number; height: number }, view: { width: number; height: number } = VIEW) {
  if (frame.width <= 0 || frame.height <= 0) return null;
  const rect = containedRect(frame, view);
  const fx = (clientX - rect.left) / rect.width;
  const fy = (clientY - rect.top) / rect.height;
  if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
  return { x: Math.round(fx * view.width), y: Math.round(fy * view.height) };
}

/** 残り時間の表示（例 28:05） */
export function remaining(expiresAt: number, now: number) {
  const s = Math.max(0, Math.floor((expiresAt - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
