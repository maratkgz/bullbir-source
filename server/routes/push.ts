// Web Push: VAPID key, subscribe/unsubscribe, notification preferences, a test push, and the
// cron-triggered dispatcher. Without VAPID keys (or CRON_SECRET for dispatch) these answer
// 503 `push/not-configured` and the rest of the API is unaffected.
import { z } from 'zod'
import { AppError } from '../errors.js'
import { header } from '../http.js'
import { enforceLimit } from '../rateLimit.js'
import type { RequestContext, Route, RouteResult } from '../router.js'
import { parseBody } from '../validate.js'
import { bearerMatches, cronSecret, isAllowedPushEndpoint, pushConfig, type PushConfig } from '../push/config.js'
import { dispatch, type DispatchStore } from '../push/dispatch.js'
import { testMessage } from '../push/messages.js'
import { webPushSender, sendToAll } from '../push/send.js'
import * as store from '../push/store.js'
import { isTimeHM, isValidTimeZone } from '../push/time.js'
import { currentUser } from './auth.js'

export const NOT_CONFIGURED = 'push/not-configured'
/** Dispatch may send many notifications; the function's maxDuration is 30 s. */
export const DISPATCH_TIMEOUT_MS = 25_000
const DISPATCH_BUDGET_MS = 20_000
const MAX_ENDPOINT = 1000
const MAX_UA = 120

/** 503 in the API's error format, plus a top-level `code` for simple clients. */
export function notConfigured(ctx: RequestContext): RouteResult {
  return {
    status: 503,
    body: { code: NOT_CONFIGURED, error: { code: NOT_CONFIGURED, message: 'Push notifications are not configured', requestId: ctx.requestId } },
  }
}

const base64url = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+=*$/)
const timeZone = z.string().max(64).refine(isValidTimeZone, { message: 'unknown time zone' })
const time = z.string().refine(isTimeHM, { message: 'must be HH:MM' })
const slot = z.object({ on: z.boolean(), time })

const endpoint = z.string().max(MAX_ENDPOINT).refine(isAllowedPushEndpoint, { message: 'unsupported push service' })

const subscribeBody = z.object({
  subscription: z.object({
    endpoint,
    expirationTime: z.number().nullable().optional(),
    keys: z.object({ p256dh: base64url(200), auth: base64url(64) }),
  }),
  tz: timeZone.optional(),
})

const unsubscribeBody = z.object({ endpoint: z.string().max(MAX_ENDPOINT) })

const prefsBody = z.object({
  reminders: z.boolean().optional(),
  morning: slot.optional(),
  evening: slot.optional(),
  weekly: slot.optional(),
  tz: timeZone.optional(),
  lang: z.enum(['ru', 'kg', 'en']).optional(),
})

const PUSH_TEST_PER_USER = { name: 'push-test-uid', limit: 5, windowSeconds: 10 * 60 }

function configOrNull(ctx: RequestContext): PushConfig | null {
  return pushConfig(ctx.env)
}

export const pushKey: Route = {
  method: 'GET',
  path: 'push/key',
  async handler(ctx) {
    const config = configOrNull(ctx)
    if (!config) return notConfigured(ctx)
    return { body: { publicKey: config.publicKey } }
  },
}

export const pushSubscribe: Route = {
  method: 'POST',
  path: 'push/subscribe',
  ipLimits: [{ name: 'push-subscribe-ip', limit: 20, windowSeconds: 10 * 60 }],
  async handler(ctx) {
    if (!configOrNull(ctx)) return notConfigured(ctx)
    const { user } = await currentUser(ctx)
    const body = await parseBody(ctx.req, subscribeBody)
    const prefs = await store.getPrefs(user.uid, body.tz ?? '')
    await store.saveSubscription({
      uid: user.uid,
      endpoint: body.subscription.endpoint,
      keys: body.subscription.keys,
      tz: body.tz ?? prefs.tz,
      ua: (header(ctx.req, 'user-agent') ?? '').slice(0, MAX_UA),
    })
    return { status: 201, body: { ok: true } }
  },
}

export const pushUnsubscribe: Route = {
  method: 'POST',
  path: 'push/unsubscribe',
  async handler(ctx) {
    const { user } = await currentUser(ctx)
    const body = await parseBody(ctx.req, unsubscribeBody)
    await store.removeUserSubscription(user.uid, body.endpoint)
    return { status: 204, body: null }
  },
}

export const pushPrefsGet: Route = {
  method: 'GET',
  path: 'push/prefs',
  async handler(ctx) {
    const { user } = await currentUser(ctx)
    return { body: { prefs: await store.getPrefs(user.uid, '') } }
  },
}

export const pushPrefsSave: Route = {
  method: 'POST',
  path: 'push/prefs',
  ipLimits: [{ name: 'push-prefs-ip', limit: 60, windowSeconds: 10 * 60 }],
  async handler(ctx) {
    const { user } = await currentUser(ctx)
    const body = await parseBody(ctx.req, prefsBody)
    const current = await store.getPrefs(user.uid, body.tz ?? '')
    const next = {
      ...current,
      ...(body.reminders !== undefined ? { reminders: body.reminders } : {}),
      ...(body.morning ? { morning: body.morning } : {}),
      ...(body.evening ? { evening: body.evening } : {}),
      ...(body.weekly ? { weekly: body.weekly } : {}),
      ...(body.tz ? { tz: body.tz } : {}),
      ...(body.lang ? { lang: body.lang } : {}),
    }
    await store.savePrefs(user.uid, next)
    return { body: { prefs: next } }
  },
}

export const pushTest: Route = {
  method: 'POST',
  path: 'push/test',
  ipLimits: [{ name: 'push-test-ip', limit: 10, windowSeconds: 10 * 60 }],
  async handler(ctx) {
    const config = configOrNull(ctx)
    if (!config) return notConfigured(ctx)
    const { user } = await currentUser(ctx)
    await enforceLimit(PUSH_TEST_PER_USER, user.uid, ctx.limiter)
    const [subs, prefs] = await Promise.all([store.listUserSubscriptions(user.uid), store.getPrefs(user.uid, '')])
    const lang = prefs.lang ?? (await store.userLang(user.uid))
    const counts = await sendToAll(subs, testMessage(lang), config, {
      send: webPushSender,
      onGone: store.deleteSubscription,
      onOk: store.markSubscriptionOk,
    })
    return { body: { ...counts, subscriptions: subs.length } }
  },
}

const firestoreStore: DispatchStore = {
  listAllSubscriptions: store.listAllSubscriptions,
  prefsFor: (_uid, fallbackTz, stored) => store.readPrefs(stored as Parameters<typeof store.readPrefs>[0], fallbackTz),
  getPrefsMany: store.getPrefsMany,
  userLang: store.userLang,
  remindersOn: store.remindersOn,
  allTasks: store.allTasks,
  allHabits: store.allHabits,
  claimSent: store.claimSent,
  deleteSubscription: store.deleteSubscription,
  markSubscriptionOk: store.markSubscriptionOk,
  getLastRunAt: store.getLastRunAt,
  setLastRunAt: store.setLastRunAt,
}

async function dispatchHandler(ctx: RequestContext): Promise<RouteResult> {
  const config = configOrNull(ctx)
  const secret = cronSecret(ctx.env)
  if (!config || !secret) return notConfigured(ctx)
  if (!bearerMatches(header(ctx.req, 'authorization'), secret)) throw new AppError('unauthorized', 'Bad cron secret')
  const started = Date.now()
  const result = await dispatch(started, config, { store: firestoreStore, send: webPushSender, deadline: started + DISPATCH_BUDGET_MS })
  return { body: result }
}

const DISPATCH_IP_LIMIT = [{ name: 'push-dispatch-ip', limit: 30, windowSeconds: 10 * 60 }]

/**
 * Cron entry point. GET (Vercel Cron, QStash with method GET) needs no Origin; POST goes through
 * the router's Origin check, so a POSTing scheduler must also send `Origin: <app origin>` (QStash:
 * `Upstash-Forward-Origin`). Both require `Authorization: Bearer <CRON_SECRET>`.
 */
export const pushDispatchGet: Route = {
  method: 'GET',
  path: 'push/dispatch',
  noHead: true,
  ipLimits: DISPATCH_IP_LIMIT,
  timeoutMs: DISPATCH_TIMEOUT_MS,
  handler: dispatchHandler,
}

export const pushDispatchPost: Route = {
  method: 'POST',
  path: 'push/dispatch',
  ipLimits: DISPATCH_IP_LIMIT,
  timeoutMs: DISPATCH_TIMEOUT_MS,
  handler: dispatchHandler,
}

export const pushRoutes: readonly Route[] = [
  pushKey,
  pushSubscribe,
  pushUnsubscribe,
  pushPrefsGet,
  pushPrefsSave,
  pushTest,
  pushDispatchGet,
  pushDispatchPost,
]
