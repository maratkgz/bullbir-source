// Time-zone math without dependencies (Intl only). Dates are 'YYYY-MM-DD' keys and times 'HH:MM'
// in the user's IANA zone; instants are epoch milliseconds (UTC).

export const MINUTE_MS = 60_000
export const DAY_MS = 24 * 60 * MINUTE_MS

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/
const TIME_HM = /^([01]\d|2[0-3]):([0-5]\d)$/

export type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number; weekday: number }

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    })
    formatters.set(tz, f)
  }
  return f
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

/** True for a zone name Intl accepts (e.g. "Asia/Bishkek", "UTC"). */
export function isValidTimeZone(tz: string): boolean {
  if (!tz || tz.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** Wall-clock fields of an instant in a zone. */
export function zonedParts(ms: number, tz: string): ZonedParts {
  const parts: Record<string, string> = {}
  for (const p of formatter(tz).formatToParts(new Date(ms))) parts[p.type] = p.value
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    weekday: WEEKDAYS[parts.weekday ?? ''] ?? 0,
  }
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

/** 'YYYY-MM-DD' of an instant in a zone. */
export function dateKeyInTz(ms: number, tz: string): string {
  const p = zonedParts(ms, tz)
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`
}

export function isDateKey(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const m = DATE_KEY.exec(value)
  if (!m) return false
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3])
}

export function isTimeHM(value: unknown): value is string {
  return typeof value === 'string' && TIME_HM.test(value)
}

/** Shifts a date key by whole days (calendar arithmetic, zone-independent). */
export function addDays(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number) as [number, number, number]
  const t = new Date(Date.UTC(y, m - 1, d + days))
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`
}

/** Day of week (0 = Sunday) of a date key. */
export function weekdayOf(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

/** Zone offset (local − UTC) in ms at an instant. */
function offsetAt(ms: number, tz: string): number {
  const p = zonedParts(ms, tz)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
  return asUtc - Math.floor(ms / MINUTE_MS) * MINUTE_MS
}

/**
 * The instant at which the wall clock in `tz` shows `dateKey time`.
 * DST gap (time does not exist): the instant one gap later (02:30 → 03:30). DST overlap (time
 * happens twice): the first occurrence.
 */
export function zonedToUtc(dateKey: string, time: string, tz: string): number {
  const [y, mo, d] = dateKey.split('-').map(Number) as [number, number, number]
  const [h, mi] = time.split(':').map(Number) as [number, number]
  const wall = Date.UTC(y, mo - 1, d, h, mi)
  // Try both offsets around the wall time; prefer the earlier one that maps back exactly.
  const candidates = [...new Set([offsetAt(wall - DAY_MS / 2, tz), offsetAt(wall + DAY_MS / 2, tz)])]
    .map((off) => wall - off)
    .sort((a, b) => a - b)
  for (const c of candidates) {
    const p = zonedParts(c, tz)
    if (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) === wall) return c
  }
  // In a gap: no candidate matches; the earlier-offset reading lands after the gap.
  return wall - offsetAt(wall - DAY_MS / 2, tz)
}

/**
 * A date key from a stored value: 'YYYY-MM-DD', a Firestore Timestamp (has toMillis/toDate),
 * a Date or epoch ms. Instants are read in the user's zone. Null when unusable.
 */
export function toDateKey(value: unknown, tz: string): string | null {
  if (value == null || value === '') return null
  if (typeof value === 'string') {
    if (isDateKey(value)) return value
    const ms = Date.parse(value)
    return Number.isFinite(ms) ? dateKeyInTz(ms, tz) : null
  }
  if (typeof value === 'number') return Number.isFinite(value) ? dateKeyInTz(value, tz) : null
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? dateKeyInTz(value.getTime(), tz) : null
  if (typeof value === 'object') {
    const v = value as { toMillis?: () => number; toDate?: () => Date }
    if (typeof v.toMillis === 'function') return toDateKey(v.toMillis(), tz)
    if (typeof v.toDate === 'function') return toDateKey(v.toDate(), tz)
  }
  return null
}
