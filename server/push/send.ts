// Delivery via web-push. One failing subscription never stops the others; gone subscriptions
// (404/410) are reported so the caller deletes them.
import webpush from 'web-push'
import { log } from '../log.js'
import type { PushConfig } from './config.js'
import type { PushPayload } from './messages.js'

export const PUSH_TTL_SECONDS = 60 * 60
const SEND_TIMEOUT_MS = 8000
const GONE = new Set([404, 410])

export type Target = { id: string; endpoint: string; keys: { p256dh: string; auth: string } }
export type SendOutcome = 'ok' | 'gone' | 'failed'

/** Injectable for tests. */
export type Sender = (target: Target, payload: PushPayload, config: PushConfig) => Promise<SendOutcome>

export const webPushSender: Sender = async (target, payload, config) => {
  try {
    await webpush.sendNotification(
      { endpoint: target.endpoint, keys: target.keys },
      JSON.stringify(payload),
      {
        vapidDetails: { subject: config.subject, publicKey: config.publicKey, privateKey: config.privateKey },
        TTL: PUSH_TTL_SECONDS,
        urgency: 'normal',
        timeout: SEND_TIMEOUT_MS,
      },
    )
    return 'ok'
  } catch (err) {
    const status = (err as { statusCode?: unknown }).statusCode
    return typeof status === 'number' && GONE.has(status) ? 'gone' : 'failed'
  }
}

/** Runs `work` over `items` with at most `limit` in flight; stops starting new ones after `deadline`. */
export async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
  deadline: number = Number.POSITIVE_INFINITY,
  now: () => number = Date.now,
): Promise<{ results: R[]; skipped: number }> {
  const results: R[] = []
  let next = 0
  let skipped = 0
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++] as T
      if (now() >= deadline) {
        skipped++
        continue
      }
      results.push(await work(item))
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker))
  return { results, skipped }
}

export type Counts = { sent: number; failed: number; removed: number }

export const emptyCounts = (): Counts => ({ sent: 0, failed: 0, removed: 0 })

export function addCounts(a: Counts, b: Counts): Counts {
  return { sent: a.sent + b.sent, failed: a.failed + b.failed, removed: a.removed + b.removed }
}

/** Sends one payload to all targets; `onGone`/`onOk` let the caller update storage. */
export async function sendToAll(
  targets: readonly Target[],
  payload: PushPayload,
  config: PushConfig,
  deps: { send: Sender; onGone: (id: string) => Promise<void>; onOk?: (id: string) => Promise<void> },
): Promise<Counts> {
  const outcomes = await Promise.all(targets.map(async (t) => {
    const outcome = await deps.send(t, payload, config).catch((): SendOutcome => 'failed')
    try {
      if (outcome === 'gone') await deps.onGone(t.id)
      else if (outcome === 'ok') await deps.onOk?.(t.id)
    } catch (err) {
      // Storage bookkeeping is best-effort; delivery already happened (or not).
      log.warn('push subscription bookkeeping failed', { outcome, err })
    }
    return outcome
  }))
  return {
    sent: outcomes.filter((o) => o === 'ok').length,
    failed: outcomes.filter((o) => o === 'failed').length,
    removed: outcomes.filter((o) => o === 'gone').length,
  }
}
