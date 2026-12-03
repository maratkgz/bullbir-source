// iCalendar (RFC 5545) feed builder: escaping, 75-octet folding, CRLF, stable UIDs. Pure.
import { addDays, DAY_MS, isDateKey, isTimeHM, MINUTE_MS, toDateKey, zonedToUtc } from './time.js'

const CRLF = '\r\n'
const MAX_LINE_OCTETS = 75
const MAX_SUMMARY_CHARS = 200
export const FEED_PAST_DAYS = 30
export const FEED_FUTURE_DAYS = 365
export const FEED_MAX_ITEMS = 1000
const REMINDER_MINUTES = 15
const EVENT_MINUTES = 60
const DONE_PREFIX = '✓ '
const UID_DOMAIN = 'bullbir.com'

/** TEXT value escaping: backslash, semicolon, comma, newlines; other control chars dropped. */
export function escapeText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n')
}

/**
 * Folds a content line to at most 75 octets per physical line (continuations start with one
 * space, which counts toward the 75). Never splits a UTF-8 sequence or a surrogate pair.
 */
export function foldLine(line: string): string {
  if (Buffer.byteLength(line, 'utf8') <= MAX_LINE_OCTETS) return line
  const parts: string[] = []
  let current = ''
  let size = 0
  let limit = MAX_LINE_OCTETS
  for (const ch of line) {
    const n = Buffer.byteLength(ch, 'utf8')
    if (size + n > limit) {
      parts.push(current)
      current = ''
      size = 0
      limit = MAX_LINE_OCTETS - 1
    }
    current += ch
    size += n
  }
  parts.push(current)
  return parts.join(`${CRLF} `)
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

/** 20261203T081500Z */
export function formatUtc(ms: number): string {
  const d = new Date(ms)
  return `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
}

/** 20261203 */
export const formatDate = (dateKey: string) => dateKey.replace(/-/g, '')

export type FeedEvent =
  | { uid: string; summary: string; kind: 'allDay'; date: string; alarm?: boolean }
  | { uid: string; summary: string; kind: 'timed'; start: number; minutes: number; alarm?: boolean }

/** Sort key (ms) used for the window filter and ordering. */
function startOf(e: FeedEvent, tz: string): number {
  return e.kind === 'timed' ? e.start : zonedToUtc(e.date, '00:00', tz)
}

function eventLines(e: FeedEvent, stamp: string): string[] {
  const lines = ['BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp}`]
  if (e.kind === 'allDay') {
    lines.push(`DTSTART;VALUE=DATE:${formatDate(e.date)}`, `DTEND;VALUE=DATE:${formatDate(addDays(e.date, 1))}`, 'TRANSP:TRANSPARENT')
  } else {
    lines.push(`DTSTART:${formatUtc(e.start)}`, `DTEND:${formatUtc(e.start + e.minutes * MINUTE_MS)}`)
  }
  lines.push(`SUMMARY:${escapeText(e.summary)}`)
  if (e.alarm) {
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escapeText(e.summary)}`, 'TRIGGER:PT0M', 'END:VALARM')
  }
  lines.push('END:VEVENT')
  return lines
}

export function buildCalendar(events: readonly FeedEvent[], now: number): string {
  const stamp = formatUtc(now)
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//BullBir//Calendar Feed//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:BullBir',
    'REFRESH-INTERVAL;VALUE=DURATION:PT30M',
    'X-PUBLISHED-TTL:PT30M',
    ...events.flatMap((e) => eventLines(e, stamp)),
    'END:VCALENDAR',
  ]
  return lines.map(foldLine).join(CRLF) + CRLF
}

// --- Mapping the user's documents to feed events ---------------------------------------------

export type FeedTask = { id: string; title: unknown; deadline: unknown; status: unknown }
export type FeedReminder = { id: string; title: unknown; date: unknown; time: unknown; done: unknown }
export type FeedCalEvent = { id: string; title: unknown; date: unknown; time: unknown; allDay: unknown }

const summaryOf = (title: unknown, fallback: string) => {
  const text = typeof title === 'string' && title.trim() ? title.trim() : fallback
  const chars = [...text]
  return chars.length > MAX_SUMMARY_CHARS ? chars.slice(0, MAX_SUMMARY_CHARS).join('') : text
}

const uidOf = (type: string, id: string) => `${type}-${id.replace(/[^A-Za-z0-9_-]/g, '')}@${UID_DOMAIN}`

export function taskEvents(tasks: readonly FeedTask[], tz: string): FeedEvent[] {
  const out: FeedEvent[] = []
  for (const t of tasks) {
    if (t.status === 'skipped') continue
    const date = toDateKey(t.deadline, tz)
    if (!date) continue
    const summary = summaryOf(t.title, 'Task')
    out.push({ uid: uidOf('task', t.id), kind: 'allDay', date, summary: t.status === 'done' ? DONE_PREFIX + summary : summary })
  }
  return out
}

export function reminderEvents(reminders: readonly FeedReminder[], tz: string): FeedEvent[] {
  const out: FeedEvent[] = []
  for (const r of reminders) {
    const date = toDateKey(r.date, tz)
    if (!date) continue
    const done = r.done === true
    const summary = done ? DONE_PREFIX + summaryOf(r.title, 'Reminder') : summaryOf(r.title, 'Reminder')
    const uid = uidOf('reminder', r.id)
    out.push(isTimeHM(r.time)
      ? { uid, kind: 'timed', start: zonedToUtc(date, r.time, tz), minutes: REMINDER_MINUTES, summary, alarm: !done }
      : { uid, kind: 'allDay', date, summary })
  }
  return out
}

export function calendarEvents(events: readonly FeedCalEvent[], tz: string): FeedEvent[] {
  const out: FeedEvent[] = []
  for (const e of events) {
    const date = toDateKey(e.date, tz)
    if (!date) continue
    const summary = summaryOf(e.title, 'Event')
    const uid = uidOf('event', e.id)
    out.push(e.allDay !== true && isTimeHM(e.time)
      ? { uid, kind: 'timed', start: zonedToUtc(date, e.time, tz), minutes: EVENT_MINUTES, summary }
      : { uid, kind: 'allDay', date, summary })
  }
  return out
}

/** Feed window: 30 days back to 365 days ahead (date keys, inclusive). */
export function feedRange(now: number, tz: string): { from: string; to: string; fromMs: number; toMs: number } {
  const fromMs = now - FEED_PAST_DAYS * DAY_MS
  const toMs = now + FEED_FUTURE_DAYS * DAY_MS
  const from = toDateKey(fromMs, tz) ?? ''
  const to = toDateKey(toMs, tz) ?? ''
  return { from, to, fromMs, toMs }
}

/** Keeps events inside the window, earliest first, at most FEED_MAX_ITEMS. */
export function selectFeedEvents(all: readonly FeedEvent[], now: number, tz: string): FeedEvent[] {
  const { from, to } = feedRange(now, tz)
  const inRange = all.filter((e) => {
    const day = e.kind === 'allDay' ? e.date : toDateKey(e.start, tz)
    return day !== null && isDateKey(day) && day >= from && day <= to
  })
  return [...inRange].sort((a, b) => startOf(a, tz) - startOf(b, tz)).slice(0, FEED_MAX_ITEMS)
}
