// The cron job: for every user with subscriptions, work out what is due in (now − 5 min, now]
// and send it once. Storage and delivery are injected so the flow is testable without Firestore.
import { log } from '../log.js'
import type { PushConfig } from './config.js'
import { toLang, type Lang } from './messages.js'
import {
  catchUpWindow, dueReminders, dueSlots, eveningDue, morningDue, weeklyDue, windowDates,
  type Due, type HabitDoc, type NotifyPrefs, type ReminderDoc, type TaskDoc, type Window,
} from './schedule.js'
import { addCounts, emptyCounts, mapLimited, sendToAll, type Counts, type Sender, type Target } from './send.js'
import type { FeedTask } from './ics.js'
import { toDateKey } from './time.js'

const USER_CONCURRENCY = 8

export type DispatchStore = {
  listAllSubscriptions(): Promise<(Target & { uid: string; tz: string; createdAt: number })[]>
  prefsFor(uid: string, fallbackTz: string, stored: unknown): NotifyPrefs
  getPrefsMany(uids: readonly string[]): Promise<Map<string, unknown>>
  userLang(uid: string): Promise<Lang>
  remindersOn(uid: string, dates: readonly string[]): Promise<ReminderDoc[]>
  allTasks(uid: string): Promise<FeedTask[]>
  allHabits(uid: string): Promise<HabitDoc[]>
  claimSent(uid: string, key: string, now: number): Promise<boolean>
  deleteSubscription(id: string): Promise<void>
  markSubscriptionOk(id: string): Promise<void>
  /** Start time of the previous run, so a late/skipped cron run is caught up. */
  getLastRunAt(): Promise<number | null>
  setLastRunAt(at: number): Promise<void>
}

export type DispatchResult = Counts & { users: number; notifications: number; errors: number; skippedUsers: number }

type UserJob = { uid: string; targets: Target[]; tz: string }

/** Groups subscriptions by user; the newest subscription's zone is the fallback zone. */
export function groupByUser(subs: readonly (Target & { uid: string; tz: string; createdAt: number })[]): UserJob[] {
  const byUid = new Map<string, UserJob & { newest: number }>()
  for (const s of subs) {
    const job = byUid.get(s.uid) ?? { uid: s.uid, targets: [], tz: s.tz, newest: -1 }
    job.targets.push({ id: s.id, endpoint: s.endpoint, keys: s.keys })
    if (s.createdAt > job.newest) {
      job.newest = s.createdAt
      job.tz = s.tz
    }
    byUid.set(s.uid, job)
  }
  return [...byUid.values()].map(({ uid, targets, tz }) => ({ uid, targets, tz }))
}

/** Everything due for one user (loads only the data the due slots need). */
async function dueFor(job: UserJob, prefs: NotifyPrefs, w: Window, store: DispatchStore): Promise<Due[]> {
  const slots = dueSlots(prefs, w)
  if (!prefs.reminders && !slots.morning && !slots.evening && !slots.weekly) return []
  const reminders = prefs.reminders ? await store.remindersOn(job.uid, windowDates(prefs.tz, w)) : []
  const nothingYet = dueReminders(prefs, reminders, w, 'ru').length === 0 && !slots.morning && !slots.evening && !slots.weekly
  if (nothingYet) return []

  const lang = prefs.lang ?? toLang(await store.userLang(job.uid))
  const out: Due[] = [...dueReminders(prefs, reminders, w, lang)]
  if (slots.morning) {
    const tasks: TaskDoc[] = (await store.allTasks(job.uid)).map((t) => ({
      title: typeof t.title === 'string' ? t.title : '',
      deadlineKey: toDateKey(t.deadline, prefs.tz),
      status: t.status,
    }))
    out.push(morningDue(slots.morning, tasks, lang))
  }
  if (slots.evening) {
    const due = eveningDue(slots.evening, await store.allHabits(job.uid), lang)
    if (due) out.push(due)
  }
  if (slots.weekly) out.push(weeklyDue(slots.weekly, lang))
  return out
}

export async function dispatch(
  now: number,
  config: PushConfig,
  deps: { store: DispatchStore; send: Sender; deadline: number },
): Promise<DispatchResult> {
  const { store } = deps
  const window = catchUpWindow(now, await store.getLastRunAt())
  const jobs = groupByUser(await store.listAllSubscriptions())
  const stored = await store.getPrefsMany(jobs.map((j) => j.uid))
  let notifications = 0
  let errors = 0

  const { results, skipped } = await mapLimited(jobs, USER_CONCURRENCY, async (job): Promise<Counts> => {
    try {
      const prefs = store.prefsFor(job.uid, job.tz, stored.get(job.uid))
      let counts = emptyCounts()
      for (const due of await dueFor(job, prefs, window, store)) {
        if (!(await store.claimSent(job.uid, due.key, now))) continue
        notifications++
        counts = addCounts(counts, await sendToAll(job.targets, due.payload, config, {
          send: deps.send,
          onGone: store.deleteSubscription,
          onOk: store.markSubscriptionOk,
        }))
      }
      return counts
    } catch (err) {
      errors++
      log.error('push dispatch failed for a user', { err })
      return emptyCounts()
    }
  }, deps.deadline)

  // Only a complete run moves the mark; if users were skipped (deadline), the next run retries them.
  if (skipped === 0) await store.setLastRunAt(now)
  const totals = results.reduce(addCounts, emptyCounts())
  return { ...totals, users: jobs.length, notifications, errors, skippedUsers: skipped }
}
