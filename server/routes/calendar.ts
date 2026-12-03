// Private iCalendar feed: a secret link (token) that calendar apps (iPhone Calendar, Google,
// Outlook) subscribe to. The token is the only credential — never logged (the router logs the
// path without the query string, and the error log has no URL).
import { createHash } from 'node:crypto'
import { AppError } from '../errors.js'
import { header } from '../http.js'
import { enforceLimit } from '../rateLimit.js'
import type { RequestContext, Route, RouteResult } from '../router.js'
import { CALENDAR_TOKEN } from '../push/config.js'
import { buildCalendar, calendarEvents, feedRange, reminderEvents, selectFeedEvents, taskEvents } from '../push/ics.js'
import * as store from '../push/store.js'
import { currentUser } from './auth.js'

export const FEED_PATH = 'calendar/feed'
const FEED_PER_TOKEN = { name: 'calendar-feed-token', limit: 30, windowSeconds: 10 * 60 }

/** RouteResult with a raw text body (see `text` in server/router.ts). */
type TextRouteResult = RouteResult & { text: string }

/** Base origin for links: the request's own Origin when allowed, else the first app origin. */
export function linkOrigin(ctx: RequestContext): string {
  const origin = header(ctx.req, 'origin')
  if (origin && ctx.env.APP_ORIGINS.includes(origin)) return origin
  return ctx.env.APP_ORIGINS[0] ?? ''
}

export function feedLinks(origin: string, token: string): { url: string; webcal: string } {
  const url = `${origin}/api/auth/${FEED_PATH}?token=${encodeURIComponent(token)}`
  return { url, webcal: url.replace(/^https?:\/\//, 'webcal://') }
}

/** The `token` query parameter (works for /api/auth/... and Vercel's rewritten /api/auth-router?...). */
export function tokenFromUrl(url: string | undefined): string | null {
  const query = (url ?? '').split('?')[1] ?? ''
  const token = new URLSearchParams(query).get('token')
  return token && CALENDAR_TOKEN.test(token) ? token : null
}

export const calendarToken: Route = {
  method: 'POST',
  path: 'calendar/token',
  ipLimits: [{ name: 'calendar-token-ip', limit: 30, windowSeconds: 10 * 60 }],
  async handler(ctx) {
    const { user } = await currentUser(ctx)
    return { body: feedLinks(linkOrigin(ctx), await store.getOrCreateCalendarToken(user.uid)) }
  },
}

export const calendarTokenReset: Route = {
  method: 'POST',
  path: 'calendar/token/reset',
  ipLimits: [{ name: 'calendar-reset-ip', limit: 10, windowSeconds: 10 * 60 }],
  async handler(ctx) {
    const { user } = await currentUser(ctx)
    return { body: feedLinks(linkOrigin(ctx), await store.resetCalendarToken(user.uid)) }
  },
}

export const calendarFeed: Route = {
  method: 'GET',
  path: FEED_PATH,
  ipLimits: [{ name: 'calendar-feed-ip', limit: 300, windowSeconds: 10 * 60 }],
  async handler(ctx) {
    const token = tokenFromUrl(ctx.req.url)
    if (!token) throw new AppError('not_found')
    await enforceLimit(FEED_PER_TOKEN, createHash('sha256').update(token).digest('hex').slice(0, 32), ctx.limiter)
    const uid = await store.calendarTokenOwner(token)
    if (!uid) throw new AppError('not_found')

    const now = Date.now()
    const tz = (await store.getPrefs(uid, '')).tz
    const { from, to } = feedRange(now, tz)
    const [tasks, reminders, events] = await Promise.all([
      store.allTasks(uid),
      store.feedReminders(uid, from, to),
      store.feedCalEvents(uid, from, to),
    ])
    const all = [...taskEvents(tasks, tz), ...reminderEvents(reminders, tz), ...calendarEvents(events, tz)]
    const result: TextRouteResult = {
      status: 200,
      body: null,
      text: buildCalendar(selectFeedEvents(all, now, tz), now),
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': 'inline; filename="bullbir.ics"',
        'Cache-Control': 'private, max-age=300',
        'Referrer-Policy': 'no-referrer',
      },
    }
    return result
  },
}

export const calendarRoutes: readonly Route[] = [calendarToken, calendarTokenReset, calendarFeed]
