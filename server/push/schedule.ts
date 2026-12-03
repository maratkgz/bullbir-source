// What is due for one user in the dispatch window (now − 5 min, now]. Pure: the route loads data,
// this decides which notifications to send and with which dedupe keys.
import { eveningMessage, morningMessage, reminderMessage, weeklyMessage, type Lang, type PushPayload } from './messages.js'
import { dateKeyInTz, isDateKey, isTimeHM, MINUTE_MS, weekdayOf, zonedToUtc } from './time.js'

/** The scheduler calls dispatch every 5 minutes; each call covers the 5 minutes before it. */
export const DISPATCH_WINDOW_MS = 5 * MINUTE_MS
/** Dedupe markers live a week (Firestore TTL policy on `expiresAt`). */
export const DEDUPE_TTL_MS = 7 * 24 * 60 * MINUTE_MS
const SUNDAY = 0

export type Slot = { on: boolean; time: string }

export type NotifyPrefs = {
  reminders: boolean
  morning: Slot
  evening: Slot
  weekly: Slot
  tz: string
  lang?: Lang
}

export const DEFAULT_TZ = 'Asia/Bishkek'

export function defaultPrefs(tz: string = DEFAULT_TZ): NotifyPrefs {
  return {
    reminders: true,
    morning: { on: true, time: '08:00' },
    evening: { on: true, time: '21:00' },
    weekly: { on: true, time: '19:00' },
    tz,
  }
}

export type Window = { from: number; to: number }

export function windowEndingAt(now: number): Window {
  return { from: now - DISPATCH_WINDOW_MS, to: now }
}

/** A late or skipped scheduler run is caught up, but never further back than this. */
export const MAX_CATCH_UP_MS = 60 * MINUTE_MS

/**
 * Window for a run: from the previous run (so a late/skipped cron loses nothing) up to now,
 * at least the normal 5 minutes and at most an hour back. Dedupe keys stop double sends.
 */
export function catchUpWindow(now: number, lastRunAt: number | null): Window {
  const normal = now - DISPATCH_WINDOW_MS
  const from = lastRunAt == null || !Number.isFinite(lastRunAt) ? normal : Math.min(lastRunAt, normal)
  return { from: Math.max(from, now - MAX_CATCH_UP_MS), to: now }
}

const inWindow = (t: number, w: Window) => t > w.from && t <= w.to

/**
 * Local dates whose `time` falls in the window (normally zero or one; the window may straddle
 * midnight, so both the local date of `from` and of `to` are tried).
 */
export function slotDatesInWindow(time: string, tz: string, w: Window): string[] {
  if (!isTimeHM(time)) return []
  const dates = [...new Set([dateKeyInTz(w.from, tz), dateKeyInTz(w.to, tz)])]
  return dates.filter((d) => inWindow(zonedToUtc(d, time, tz), w))
}

/** Local dates touched by the window — reminders are queried by these. */
export function windowDates(tz: string, w: Window): string[] {
  return [...new Set([dateKeyInTz(w.from, tz), dateKeyInTz(w.to, tz)])]
}

export type ReminderDoc = { id: string; title: string; date: unknown; time: unknown; done: unknown }
export type TaskDoc = { title: string; deadlineKey: string | null; status: unknown }
export type HabitDoc = { completions: unknown }

export type Due = { key: string; payload: PushPayload }

/** Dedupe key per reminder occurrence (moving the time re-arms it). */
export function reminderKey(id: string, date: string, time: string): string {
  return `rem:${id}:${date}:${time.replace(':', '')}`
}

export const slotKey = (kind: 'morning' | 'evening' | 'weekly', date: string) => `${kind}:${date}`

/** Firestore id of a dedupe marker. Ids may not contain '/'. */
export function sentMarkerId(uid: string, key: string): string {
  return `${uid}_${key}`.replace(/\//g, '_').slice(0, 1400)
}

export function dueReminders(prefs: NotifyPrefs, reminders: readonly ReminderDoc[], w: Window, lang: Lang): Due[] {
  if (!prefs.reminders) return []
  const out: Due[] = []
  for (const r of reminders) {
    if (r.done === true || !isDateKey(r.date) || !isTimeHM(r.time)) continue
    if (!inWindow(zonedToUtc(r.date, r.time, prefs.tz), w)) continue
    out.push({ key: reminderKey(r.id, r.date, r.time), payload: reminderMessage(lang, { id: r.id, title: String(r.title ?? '') }) })
  }
  return out
}

/** Which daily slots fire in this window (data for them is loaded only when they do). */
export function dueSlots(prefs: NotifyPrefs, w: Window): { morning?: string; evening?: string; weekly?: string } {
  const pick = (slot: Slot) => (slot.on ? slotDatesInWindow(slot.time, prefs.tz, w)[0] : undefined)
  const morning = pick(prefs.morning)
  const evening = pick(prefs.evening)
  const weeklyDate = pick(prefs.weekly)
  const weekly = weeklyDate && weekdayOf(weeklyDate) === SUNDAY ? weeklyDate : undefined
  return {
    ...(morning ? { morning } : {}),
    ...(evening ? { evening } : {}),
    ...(weekly ? { weekly } : {}),
  }
}

export function morningDue(date: string, tasks: readonly TaskDoc[], lang: Lang): Due {
  const open = tasks.filter((t) => t.deadlineKey === date && t.status !== 'done' && t.status !== 'skipped')
  return { key: slotKey('morning', date), payload: morningMessage(lang, open.map((t) => String(t.title ?? ''))) }
}

/** Evening nudge only when at least one habit is not completed that day. */
export function eveningDue(date: string, habits: readonly HabitDoc[], lang: Lang): Due | null {
  const left = habits.filter((h) => !(Array.isArray(h.completions) && h.completions.includes(date))).length
  return left > 0 ? { key: slotKey('evening', date), payload: eveningMessage(lang, left) } : null
}

export function weeklyDue(date: string, lang: Lang): Due {
  return { key: slotKey('weekly', date), payload: weeklyMessage(lang) }
}
