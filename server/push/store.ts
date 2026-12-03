// Firestore access for push + calendar (admin SDK, server-only top-level collections; clients
// never read them, so no rules are involved).
import { FieldValue, Timestamp, type DocumentData, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore'
import { adminDb } from '../firebaseAdmin.js'
import { newCalendarToken, subscriptionId } from './config.js'
import type { FeedCalEvent, FeedReminder, FeedTask } from './ics.js'
import { toLang, type Lang } from './messages.js'
import { DEDUPE_TTL_MS, defaultPrefs, sentMarkerId, type NotifyPrefs, type ReminderDoc, type Slot } from './schedule.js'
import { isTimeHM, isValidTimeZone } from './time.js'

export const COLLECTIONS = {
  subscriptions: 'push_subscriptions',
  prefs: 'notify_prefs',
  sent: 'push_sent',
  calendarTokens: 'calendar_tokens',
  meta: 'push_meta',
} as const

const DISPATCH_META_DOC = 'dispatch'

/** When the previous dispatch run started (ms), or null before the first run. */
export async function getLastRunAt(): Promise<number | null> {
  const snap = await db().collection(COLLECTIONS.meta).doc(DISPATCH_META_DOC).get()
  const value = snap.data()?.lastRunAt
  return value instanceof Timestamp ? value.toMillis() : null
}

export async function setLastRunAt(at: number): Promise<void> {
  await db().collection(COLLECTIONS.meta).doc(DISPATCH_META_DOC).set({ lastRunAt: Timestamp.fromMillis(at) })
}

export const MAX_SUBSCRIPTIONS_PER_USER = 5
const MAX_DOCS_READ = 2000
const ALREADY_EXISTS = 6

export type StoredSubscription = {
  id: string
  uid: string
  endpoint: string
  keys: { p256dh: string; auth: string }
  tz: string
  createdAt: number
}

const db = (): Firestore => adminDb()

const millis = (v: unknown): number => (v instanceof Timestamp ? v.toMillis() : typeof v === 'number' ? v : 0)

function toSubscription(id: string, d: DocumentData): StoredSubscription | null {
  const keys = d.keys as { p256dh?: unknown; auth?: unknown } | undefined
  if (typeof d.uid !== 'string' || typeof d.endpoint !== 'string') return null
  if (typeof keys?.p256dh !== 'string' || typeof keys.auth !== 'string') return null
  return { id, uid: d.uid, endpoint: d.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, tz: typeof d.tz === 'string' ? d.tz : '', createdAt: millis(d.createdAt) }
}

// --- Subscriptions --------------------------------------------------------------------------

export async function saveSubscription(input: { uid: string; endpoint: string; keys: { p256dh: string; auth: string }; tz: string; ua: string }): Promise<void> {
  const ref = db().collection(COLLECTIONS.subscriptions).doc(subscriptionId(input.endpoint))
  await db().runTransaction(async (tx) => {
    const existing = await tx.get(ref)
    const prev = existing.exists ? existing.data() : undefined
    // An endpoint belongs to one browser; re-subscribing on a shared device moves it to the new user.
    tx.set(ref, {
      uid: input.uid,
      endpoint: input.endpoint,
      keys: input.keys,
      tz: input.tz,
      ua: input.ua,
      createdAt: prev && prev.uid === input.uid && prev.createdAt ? prev.createdAt : FieldValue.serverTimestamp(),
      lastOkAt: prev?.lastOkAt ?? null,
    })
  })
  await trimSubscriptions(input.uid)
}

/** Keeps the newest MAX_SUBSCRIPTIONS_PER_USER subscriptions of a user. */
async function trimSubscriptions(uid: string): Promise<void> {
  const subs = await listUserSubscriptions(uid)
  const extra = [...subs].sort((a, b) => b.createdAt - a.createdAt).slice(MAX_SUBSCRIPTIONS_PER_USER)
  await Promise.all(extra.map((s) => deleteSubscription(s.id)))
}

export async function listUserSubscriptions(uid: string): Promise<StoredSubscription[]> {
  const snap = await db().collection(COLLECTIONS.subscriptions).where('uid', '==', uid).limit(50).get()
  return snap.docs.map((d) => toSubscription(d.id, d.data())).filter((s): s is StoredSubscription => s !== null)
}

/** Every subscription, for the dispatcher. */
export async function listAllSubscriptions(): Promise<StoredSubscription[]> {
  const snap = await db().collection(COLLECTIONS.subscriptions).get()
  return snap.docs.map((d) => toSubscription(d.id, d.data())).filter((s): s is StoredSubscription => s !== null)
}

/** Removes the caller's subscription for an endpoint (someone else's is left alone). */
export async function removeUserSubscription(uid: string, endpoint: string): Promise<void> {
  const ref = db().collection(COLLECTIONS.subscriptions).doc(subscriptionId(endpoint))
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (snap.exists && snap.data()?.uid === uid) tx.delete(ref)
  })
}

export async function deleteSubscription(id: string): Promise<void> {
  await db().collection(COLLECTIONS.subscriptions).doc(id).delete()
}

export async function markSubscriptionOk(id: string): Promise<void> {
  await db().collection(COLLECTIONS.subscriptions).doc(id).update({ lastOkAt: FieldValue.serverTimestamp() })
}

// --- Preferences ----------------------------------------------------------------------------

function readSlot(v: unknown, fallback: Slot): Slot {
  const s = v as { on?: unknown; time?: unknown } | undefined
  return {
    on: typeof s?.on === 'boolean' ? s.on : fallback.on,
    time: isTimeHM(s?.time) ? s.time : fallback.time,
  }
}

/** Stored prefs merged over the defaults (tolerates partial/old documents). */
export function readPrefs(data: DocumentData | undefined, fallbackTz: string): NotifyPrefs {
  const base = defaultPrefs(isValidTimeZone(fallbackTz) ? fallbackTz : undefined)
  if (!data) return base
  const tz = typeof data.tz === 'string' && isValidTimeZone(data.tz) ? data.tz : base.tz
  return {
    reminders: typeof data.reminders === 'boolean' ? data.reminders : base.reminders,
    morning: readSlot(data.morning, base.morning),
    evening: readSlot(data.evening, base.evening),
    weekly: readSlot(data.weekly, base.weekly),
    tz,
    ...(data.lang === 'ru' || data.lang === 'kg' || data.lang === 'en' ? { lang: data.lang as Lang } : {}),
  }
}

export async function getPrefs(uid: string, fallbackTz: string): Promise<NotifyPrefs> {
  const snap = await db().collection(COLLECTIONS.prefs).doc(uid).get()
  return readPrefs(snap.exists ? snap.data() : undefined, fallbackTz)
}

/** Prefs of many users in one round trip; missing documents → undefined. */
export async function getPrefsMany(uids: readonly string[]): Promise<Map<string, DocumentData | undefined>> {
  const out = new Map<string, DocumentData | undefined>()
  if (uids.length === 0) return out
  const refs = uids.map((u) => db().collection(COLLECTIONS.prefs).doc(u))
  const snaps = await db().getAll(...refs)
  snaps.forEach((s, i) => out.set(uids[i] as string, s.exists ? s.data() : undefined))
  return out
}

export async function savePrefs(uid: string, prefs: NotifyPrefs): Promise<void> {
  await db().collection(COLLECTIONS.prefs).doc(uid).set({ ...prefs, updatedAt: FieldValue.serverTimestamp() })
}

// --- Dedupe ---------------------------------------------------------------------------------

/**
 * Claims a notification key atomically. True the first time; false when already sent. Claimed
 * before sending, so a crash never causes a duplicate (at-most-once).
 */
export async function claimSent(uid: string, key: string, now: number): Promise<boolean> {
  try {
    await db().collection(COLLECTIONS.sent).doc(sentMarkerId(uid, key)).create({
      uid,
      key,
      sentAt: Timestamp.fromMillis(now),
      expiresAt: Timestamp.fromMillis(now + DEDUPE_TTL_MS),
    })
    return true
  } catch (err) {
    if ((err as { code?: unknown }).code === ALREADY_EXISTS) return false
    throw err
  }
}

// --- User data (read-only) ------------------------------------------------------------------

const userCol = (uid: string, name: string) => db().collection('users').doc(uid).collection(name)

export async function userLang(uid: string): Promise<Lang> {
  const snap = await db().collection('users').doc(uid).get()
  return toLang(snap.data()?.language)
}

export async function remindersOn(uid: string, dates: readonly string[]): Promise<ReminderDoc[]> {
  if (dates.length === 0) return []
  const snap = await userCol(uid, 'reminders').where('date', 'in', [...dates]).limit(500).get()
  return snap.docs.map((d) => { const v = d.data(); return { id: d.id, title: v.title, date: v.date, time: v.time, done: v.done } })
}

export async function allTasks(uid: string): Promise<FeedTask[]> {
  const snap = await userCol(uid, 'tasks').select('title', 'deadline', 'status').limit(MAX_DOCS_READ).get()
  return snap.docs.map((d) => { const v = d.data(); return { id: d.id, title: v.title, deadline: v.deadline, status: v.status } })
}

export async function allHabits(uid: string): Promise<{ completions: unknown }[]> {
  const snap = await userCol(uid, 'habits').select('completions').limit(MAX_DOCS_READ).get()
  return snap.docs.map((d) => ({ completions: d.data().completions }))
}

/** Reminders and events whose 'YYYY-MM-DD' date lies in [from, to]. */
export async function datedDocs(uid: string, name: 'reminders' | 'events', from: string, to: string): Promise<QueryDocumentSnapshot[]> {
  const snap = await userCol(uid, name).where('date', '>=', from).where('date', '<=', to).limit(MAX_DOCS_READ).get()
  return snap.docs
}

export async function feedReminders(uid: string, from: string, to: string): Promise<FeedReminder[]> {
  return (await datedDocs(uid, 'reminders', from, to)).map((d) => { const v = d.data(); return { id: d.id, title: v.title, date: v.date, time: v.time, done: v.done } })
}

export async function feedCalEvents(uid: string, from: string, to: string): Promise<FeedCalEvent[]> {
  return (await datedDocs(uid, 'events', from, to)).map((d) => { const v = d.data(); return { id: d.id, title: v.title, date: v.date, time: v.time, allDay: v.allDay } })
}

// --- Calendar tokens ------------------------------------------------------------------------

export async function calendarTokenOwner(token: string): Promise<string | null> {
  const snap = await db().collection(COLLECTIONS.calendarTokens).doc(token).get()
  const uid = snap.exists ? snap.data()?.uid : undefined
  return typeof uid === 'string' ? uid : null
}

async function userTokens(uid: string): Promise<QueryDocumentSnapshot[]> {
  return (await db().collection(COLLECTIONS.calendarTokens).where('uid', '==', uid).limit(20).get()).docs
}

async function createToken(uid: string): Promise<string> {
  const token = newCalendarToken()
  await db().collection(COLLECTIONS.calendarTokens).doc(token).create({ uid, createdAt: FieldValue.serverTimestamp() })
  return token
}

/** The user's existing feed token, or a new one. */
export async function getOrCreateCalendarToken(uid: string): Promise<string> {
  const existing = await userTokens(uid)
  return existing[0]?.id ?? createToken(uid)
}

/** Deletes every old token of the user and issues a new one (old feed URLs stop working). */
export async function resetCalendarToken(uid: string): Promise<string> {
  const old = await userTokens(uid)
  await Promise.all(old.map((d) => d.ref.delete()))
  return createToken(uid)
}
