// Same-origin calls for push notifications and the calendar feed (server contract: /api/auth/push/*,
// /api/auth/calendar/*). Reuses the auth API client, so errors carry `.code` / `.status` / `.apiCode`.
import { authGet, authPost } from '../auth/api'

const HTTP_SERVICE_UNAVAILABLE = 503
const NOT_CONFIGURED = 'push/not-configured'

/**
 * True when the server says push isn't set up yet (503 `push/not-configured`, or any 503 on the key).
 * @param {unknown} err
 * @returns {boolean}
 */
export function isNotConfigured(err) {
  if (!err || typeof err !== 'object') return false
  return err.apiCode === NOT_CONFIGURED || err.status === HTTP_SERVICE_UNAVAILABLE
}

/** @returns {Promise<string|null>} VAPID public key, or null when the server isn't configured */
export async function fetchPublicKey() {
  try {
    const { publicKey } = await authGet('push/key')
    return typeof publicKey === 'string' && publicKey ? publicKey : null
  } catch (err) {
    if (isNotConfigured(err)) return null
    throw err
  }
}

/** @param {PushSubscriptionJSON} subscription @param {string} tz */
export const saveSubscription = (subscription, tz) => authPost('push/subscribe', { subscription, tz })

/** @param {string} endpoint */
export const removeSubscription = (endpoint) => authPost('push/unsubscribe', { endpoint })

/** @returns {Promise<unknown>} raw prefs (normalize before use) */
export async function fetchPrefs() {
  const { prefs } = await authGet('push/prefs')
  return prefs
}

/** @param {object} prefs normalized prefs @param {string} tz */
export const savePrefs = (prefs, tz) => authPost('push/prefs', { ...prefs, tz })

export const sendTestPush = () => authPost('push/test', {})

/**
 * @param {unknown} data
 * @returns {{ url: string, webcal: string }}
 */
function readCalendarLink(data) {
  const url = typeof data?.url === 'string' ? data.url : ''
  const webcal = typeof data?.webcal === 'string' ? data.webcal : ''
  if (!url.startsWith('https://') || !webcal.startsWith('webcal://')) {
    const err = new Error('Unexpected calendar link')
    err.code = 'auth/internal'
    throw err
  }
  return { url, webcal }
}

export const fetchCalendarLink = async () => readCalendarLink(await authPost('calendar/token', {}))
export const resetCalendarLink = async () => readCalendarLink(await authPost('calendar/token/reset', {}))
