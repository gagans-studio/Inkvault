// 日付の計算に使うタイムゾーン。サーバーは INKVAULT_TIMEZONE（無ければ OS の設定）、画面はサーバーの値（/api/about）に合わせる。
// 「今日」「今週」「明日の朝」は、どの端末から見ても同じ日付にする。

const system = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

function valid(tz: string | undefined): tz is string {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const fromEnv = typeof process !== "undefined" ? process.env?.INKVAULT_TIMEZONE : undefined;
let zone = valid(fromEnv) ? fromEnv : system();
let fmt: Intl.DateTimeFormat | null = null;

export const getTimeZone = () => zone;

/** 不正な名前は無視する */
export function setTimeZone(tz: string | undefined) {
  if (!valid(tz) || tz === zone) return;
  zone = tz;
  fmt = null;
}

/** その時刻の、UTC からのずれ（ms）。夏時間も見る */
export function tzOffsetMs(ms: number): number {
  fmt ??= new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  const p: Record<string, number> = {};
  for (const x of fmt.formatToParts(ms)) if (x.type !== "literal") p[x.type] = Number(x.value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** その時刻の日付（YYYY-MM-DD） */
export const localDay = (ms: number = Date.now()) => new Date(ms + tzOffsetMs(ms)).toISOString().slice(0, 10);

/** 日付（YYYY-MM-DD）を n 日ずらす */
export const shiftDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** 「その日」の区切りの時（朝 5 時）。夜更かしで 0 時を過ぎても、朝 5 時までは前の日として数える */
export const DAY_START_HOUR = 5;

/** `now` を含む「その日」の始まり（ms）。区切りは朝 `hour` 時（アプリのタイムゾーン）。朝 5 時前なら前日の朝 5 時 */
export function startOfDayAt(now: number = Date.now(), hour: number = DAY_START_HOUR): number {
  const off = tzOffsetMs(now);
  const shift = hour * 3_600_000;
  return Math.floor((now + off - shift) / 86_400_000) * 86_400_000 + shift - off;
}
