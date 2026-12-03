import webpush from 'web-push'
import { describe, expect, it, vi } from 'vitest'
import { bearerMatches, cronSecret, isAllowedPushEndpoint, newCalendarToken, CALENDAR_TOKEN, pushConfig, subscriptionId } from '../../server/push/config.js'
import { dispatch, groupByUser, type DispatchStore } from '../../server/push/dispatch.js'
import { mapLimited, sendToAll, type Sender } from '../../server/push/send.js'
import { readPrefs } from '../../server/push/store.js'
import { captureLogs } from '../../server/log.js'

const keys = webpush.generateVAPIDKeys()
const ENV = { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: 'mailto:ops@bullbir.com' }
const CONFIG = pushConfig(ENV)!

describe('push config', () => {
  it('accepts a real VAPID pair and rejects missing or malformed values', () => {
    expect(CONFIG).toEqual({ publicKey: keys.publicKey, privateKey: keys.privateKey, subject: 'mailto:ops@bullbir.com' })
    expect(pushConfig({})).toBeNull()
    expect(pushConfig({ ...ENV, VAPID_PUBLIC_KEY: 'abc' })).toBeNull()
    expect(pushConfig({ ...ENV, VAPID_SUBJECT: 'http://insecure.example' })).toBeNull()
    expect(pushConfig({ ...ENV, VAPID_SUBJECT: 'https://bullbir.com' })).not.toBeNull()
  })

  it('requires a long cron secret and compares the bearer token exactly', () => {
    expect(cronSecret({ CRON_SECRET: 'short' })).toBeNull()
    const secret = 's'.repeat(40)
    expect(cronSecret({ CRON_SECRET: secret })).toBe(secret)
    expect(bearerMatches(`Bearer ${secret}`, secret)).toBe(true)
    expect(bearerMatches(`Bearer ${secret}x`, secret)).toBe(false)
    expect(bearerMatches(secret, secret)).toBe(false)
    expect(bearerMatches(undefined, secret)).toBe(false)
  })

  it('only delivers to known push services over https (no SSRF)', () => {
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true)
    expect(isAllowedPushEndpoint('https://web.push.apple.com/QK1')).toBe(true)
    expect(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(true)
    expect(isAllowedPushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=x')).toBe(true)
    expect(isAllowedPushEndpoint('http://fcm.googleapis.com/x')).toBe(false)
    expect(isAllowedPushEndpoint('https://evil.com/fcm.googleapis.com')).toBe(false)
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com.evil.com/x')).toBe(false)
    expect(isAllowedPushEndpoint('https://169.254.169.254/latest')).toBe(false)
  })

  it('derives ids and tokens', () => {
    expect(subscriptionId('https://x')).toMatch(/^[0-9a-f]{64}$/)
    const t = newCalendarToken()
    expect(t).toMatch(CALENDAR_TOKEN)
    expect(newCalendarToken()).not.toBe(t)
  })

  it('merges stored prefs over defaults and ignores junk', () => {
    expect(readPrefs(undefined, 'Europe/Berlin')).toMatchObject({ reminders: true, tz: 'Europe/Berlin', morning: { on: true, time: '08:00' } })
    expect(readPrefs({ reminders: false, morning: { on: false, time: '25:00' }, tz: 'Nope/Zone', lang: 'kg' }, 'bad')).toEqual({
      reminders: false,
      morning: { on: false, time: '08:00' },
      evening: { on: true, time: '21:00' },
      weekly: { on: true, time: '19:00' },
      tz: 'Asia/Bishkek',
      lang: 'kg',
    })
  })
})

describe('sending', () => {
  it('mapLimited respects the concurrency limit and the deadline', async () => {
    let inFlight = 0
    let peak = 0
    const { results } = await mapLimited([1, 2, 3, 4, 5, 6], 2, async (n) => {
      inFlight++
      peak = Math.max(peak, inFlight)
      await new Promise((r) => setTimeout(r, 1))
      inFlight--
      return n * 2
    })
    expect(peak).toBeLessThanOrEqual(2)
    expect([...results].sort((a, b) => a - b)).toEqual([2, 4, 6, 8, 10, 12])
    const late = await mapLimited([1, 2, 3], 2, async (n) => n, 0)
    expect(late).toEqual({ results: [], skipped: 3 })
  })

  it('sendToAll counts outcomes, removes gone subscriptions and survives a throwing sender', async () => {
    const outcomes: Record<string, 'ok' | 'gone' | 'failed' | 'throw'> = { a: 'ok', b: 'gone', c: 'failed', d: 'throw' }
    const send: Sender = async (t) => {
      const o = outcomes[t.id]
      if (o === 'throw') throw new Error('boom')
      return o ?? 'failed'
    }
    const onGone = vi.fn(async () => {})
    const target = (id: string) => ({ id, endpoint: `https://fcm.googleapis.com/${id}`, keys: { p256dh: 'p', auth: 'a' } })
    const counts = await sendToAll(['a', 'b', 'c', 'd'].map(target), { title: 't', body: 'b', url: '/', tag: 'x' }, CONFIG, { send, onGone })
    expect(counts).toEqual({ sent: 1, failed: 2, removed: 1 })
    expect(onGone).toHaveBeenCalledWith('b')
  })
})

describe('dispatch', () => {
  // 2026-12-03 02:00Z = 08:00 in Bishkek (morning slot).
  const NOW = Date.parse('2026-12-03T02:00:00Z')

  function fakeStore(over: Partial<DispatchStore> = {}) {
    const claimed = new Set<string>()
    let lastRunAt: number | null = null
    const store: DispatchStore = {
      getLastRunAt: async () => lastRunAt,
      setLastRunAt: async (at) => { lastRunAt = at },
      listAllSubscriptions: async () => [
        { id: 's1', uid: 'u1', endpoint: 'https://fcm.googleapis.com/1', keys: { p256dh: 'p', auth: 'a' }, tz: 'Asia/Bishkek', createdAt: 1 },
        { id: 's2', uid: 'u1', endpoint: 'https://fcm.googleapis.com/2', keys: { p256dh: 'p', auth: 'a' }, tz: 'Asia/Bishkek', createdAt: 2 },
        { id: 's3', uid: 'u2', endpoint: 'https://fcm.googleapis.com/3', keys: { p256dh: 'p', auth: 'a' }, tz: 'Europe/Berlin', createdAt: 1 },
      ],
      prefsFor: (_uid, tz, stored) => readPrefs(stored as undefined, tz),
      getPrefsMany: async () => new Map(),
      userLang: async () => 'ru',
      remindersOn: async (uid) => (uid === 'u1' ? [{ id: 'r1', title: 'Pills', date: '2026-12-03', time: '08:00', done: false }] : []),
      allTasks: async () => [{ id: 't1', title: 'Report', deadline: '2026-12-03', status: 'todo' }],
      allHabits: async () => [],
      claimSent: async (uid, key) => {
        const id = `${uid}_${key}`
        if (claimed.has(id)) return false
        claimed.add(id)
        return true
      },
      deleteSubscription: vi.fn(async () => {}),
      markSubscriptionOk: vi.fn(async () => {}),
      ...over,
    }
    return store
  }

  it('groups subscriptions by user, using the newest zone', () => {
    const jobs = groupByUser([
      { id: 'a', uid: 'u', endpoint: 'e1', keys: { p256dh: 'p', auth: 'a' }, tz: 'UTC', createdAt: 1 },
      { id: 'b', uid: 'u', endpoint: 'e2', keys: { p256dh: 'p', auth: 'a' }, tz: 'Asia/Bishkek', createdAt: 5 },
    ])
    expect(jobs).toHaveLength(1)
    expect(jobs[0]?.tz).toBe('Asia/Bishkek')
    expect(jobs[0]?.targets.map((t) => t.id)).toEqual(['a', 'b'])
  })

  it('sends what is due once per key, and nothing on a repeated run', async () => {
    const store = fakeStore()
    const payloads: string[] = []
    const send: Sender = async (t, p) => { payloads.push(`${t.id}:${p.tag}`); return 'ok' }
    const first = await dispatch(NOW, CONFIG, { store, send, deadline: Number.POSITIVE_INFINITY })
    // u1 (Bishkek): reminder + morning → 2 notifications × 2 devices. u2 (Berlin, 03:00): nothing.
    expect(first).toMatchObject({ users: 2, notifications: 2, sent: 4, failed: 0, removed: 0, errors: 0 })
    expect(payloads.sort()).toEqual(['s1:morning', 's1:rem-r1', 's2:morning', 's2:rem-r1'])
    const again = await dispatch(NOW, CONFIG, { store, send, deadline: Number.POSITIVE_INFINITY })
    expect(again).toMatchObject({ notifications: 0, sent: 0 })
  })

  it('catches up after a late or skipped scheduler run (GitHub cron drifts)', async () => {
    // Last run 07:40 Bishkek; the next one only at 08:20. The 08:00 reminder + morning must still go.
    const store = fakeStore({ getLastRunAt: async () => Date.parse('2026-12-03T01:40:00Z') })
    const tags: string[] = []
    const send: Sender = async (_t, p) => { tags.push(p.tag); return 'ok' }
    const later = Date.parse('2026-12-03T02:20:00Z')
    const res = await dispatch(later, CONFIG, { store, send, deadline: Number.POSITIVE_INFINITY })
    expect(res.notifications).toBe(2)
    expect([...new Set(tags)].sort()).toEqual(['morning', 'rem-r1'])
  })

  it('never looks back more than an hour, and moves the mark only after a full run', async () => {
    const set = vi.fn(async () => {})
    const store = fakeStore({ getLastRunAt: async () => Date.parse('2026-12-02T00:00:00Z'), setLastRunAt: set })
    const send: Sender = async () => 'ok'
    // 2 h after 08:00 Bishkek: the 08:00 items are older than the 1 h catch-up limit.
    const res = await dispatch(Date.parse('2026-12-03T04:00:00Z'), CONFIG, { store, send, deadline: Number.POSITIVE_INFINITY })
    expect(res.notifications).toBe(0)
    expect(set).toHaveBeenCalledTimes(1)
  })

  it('one user failing does not stop the batch', async () => {
    const store = fakeStore({
      remindersOn: async (uid) => { if (uid === 'u1') throw new Error('firestore down'); return [] },
      listAllSubscriptions: async () => [
        { id: 's1', uid: 'u1', endpoint: 'https://fcm.googleapis.com/1', keys: { p256dh: 'p', auth: 'a' }, tz: 'Asia/Bishkek', createdAt: 1 },
        { id: 's4', uid: 'u3', endpoint: 'https://fcm.googleapis.com/4', keys: { p256dh: 'p', auth: 'a' }, tz: 'Asia/Bishkek', createdAt: 1 },
      ],
    })
    const logs: string[] = []
    const restore = captureLogs((l) => logs.push(l))
    const result = await dispatch(NOW, CONFIG, { store, send: async () => 'gone', deadline: Number.POSITIVE_INFINITY }).finally(restore)
    expect(logs.join(' ')).toContain('push dispatch failed for a user')
    expect(result).toMatchObject({ users: 2, errors: 1, notifications: 1, removed: 1 })
    expect(store.deleteSubscription).toHaveBeenCalledWith('s4')
  })
})
