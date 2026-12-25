// 期限のすぐ選べる候補（今日・明日・今週末・今月末）と、カレンダーの月の並べ方。日付は YYYY-MM-DD（アプリのタイムゾーン）。

const DAY = 86_400_000;
const ms = (day: string) => Date.parse(`${day}T00:00:00Z`);
const fmt = (t: number) => new Date(t).toISOString().slice(0, 10);

/** day を n 日ずらす */
export const addDays = (day: string, n: number) => fmt(ms(day) + n * DAY);
/** 曜日（0=日 … 6=土） */
export const weekdayOf = (day: string) => new Date(ms(day)).getUTCDay();
/** その月の最終日 */
export const monthEnd = (day: string) => {
  const d = new Date(ms(day));
  return fmt(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
};
/** 今週末: 今日以降でいちばん近い土曜。ただし日曜なら今日（日曜） */
export const weekendOf = (day: string) => {
  const w = weekdayOf(day);
  return w === 0 ? day : addDays(day, 6 - w);
};

export const DUE_PRESETS = (today: string): { label: string; due: string }[] => [
  { label: "今日", due: today },
  { label: "明日", due: addDays(today, 1) },
  { label: "今週末", due: weekendOf(today) },
  { label: "今月末", due: monthEnd(today) },
];

/** 月のカレンダー（日曜はじまり）。前後の月の日は null で埋め、7 の倍数の長さにする */
export function monthGrid(year: number, month: number): (string | null)[] {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells: (string | null)[] = Array(first.getUTCDay()).fill(null);
  for (let d = 1; d <= days; d++) cells.push(fmt(Date.UTC(year, month - 1, d)));
  while (cells.length % 7) cells.push(null);
  return cells;
}

/** 一覧に出す短い表記（今日・明日・M/D） */
export function dueShort(due: string, today: string): string {
  if (due === today) return "今日";
  if (due === addDays(today, 1)) return "明日";
  return `${Number(due.slice(5, 7))}/${Number(due.slice(8, 10))}`;
}
