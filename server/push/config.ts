// Push configuration from the (optional) environment, the cron secret check, and the push-service
// allowlist. Missing or malformed values switch the feature off — they never stop the server.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

export type PushConfig = { publicKey: string; privateKey: string; subject: string }

type PushEnv = {
  VAPID_PUBLIC_KEY?: string | undefined
  VAPID_PRIVATE_KEY?: string | undefined
  VAPID_SUBJECT?: string | undefined
  CRON_SECRET?: string | undefined
}

const BASE64URL = /^[A-Za-z0-9_-]+$/
const VAPID_PUBLIC_BYTES = 65
const VAPID_PRIVATE_BYTES = 32
export const MIN_CRON_SECRET_CHARS = 32

const base64urlBytes = (v: string) => (BASE64URL.test(v) ? Buffer.from(v, 'base64url').length : -1)

function validSubject(v: string): boolean {
  if (/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return true
  try {
    return new URL(v).protocol === 'https:'
  } catch {
    return false
  }
}

/** VAPID details, or null when push is not configured (or misconfigured). */
export function pushConfig(env: PushEnv): PushConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim() ?? ''
  const privateKey = env.VAPID_PRIVATE_KEY?.trim() ?? ''
  const subject = env.VAPID_SUBJECT?.trim() ?? ''
  if (base64urlBytes(publicKey) !== VAPID_PUBLIC_BYTES) return null
  if (base64urlBytes(privateKey) !== VAPID_PRIVATE_BYTES) return null
  if (!validSubject(subject)) return null
  return { publicKey, privateKey, subject }
}

export function cronSecret(env: PushEnv): string | null {
  const s = env.CRON_SECRET?.trim() ?? ''
  return s.length >= MIN_CRON_SECRET_CHARS ? s : null
}

const digest = (v: string) => createHash('sha256').update(v, 'utf8').digest()

/** Constant-time check of `Authorization: Bearer <secret>`. */
export function bearerMatches(authorization: string | undefined, secret: string): boolean {
  const m = /^Bearer (.+)$/.exec(authorization?.trim() ?? '')
  if (!m?.[1]) return false
  return timingSafeEqual(digest(m[1]), digest(secret))
}

/**
 * Push services we deliver to. The endpoint comes from the browser, so without an allowlist the
 * server could be made to POST to arbitrary URLs (SSRF).
 */
const PUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'push.apple.com',
  'push.services.mozilla.com',
  'notify.windows.com',
]

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false
  const host = url.hostname.toLowerCase()
  return PUSH_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))
}

/** Firestore id of a subscription: SHA-256 of the endpoint (hex). */
export function subscriptionId(endpoint: string): string {
  return createHash('sha256').update(endpoint, 'utf8').digest('hex')
}

/** Calendar feed token: 32 random bytes, base64url (43 chars). */
export function newCalendarToken(): string {
  return randomBytes(32).toString('base64url')
}

export const CALENDAR_TOKEN = /^[A-Za-z0-9_-]{43}$/
