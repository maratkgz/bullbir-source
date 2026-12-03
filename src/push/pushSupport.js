// Pure helpers for Web Push: platform detection, VAPID key decoding and preference shaping.
// No DOM access here — callers pass in the bits of `navigator`/`window` they have, so it is unit-testable.

/** Support states the notifications card renders. */
export const SUPPORT = Object.freeze({
  SUPPORTED: 'supported',
  // iPhone/iPad in a Safari tab: push only works for a web app opened from the home screen (iOS 16.4+).
  IOS_HOME_SCREEN: 'ios-home-screen',
  // Home-screen app on iOS without the push APIs: iOS older than 16.4.
  IOS_UPDATE: 'ios-update',
  UNSUPPORTED: 'unsupported',
})

const IOS_UA = /iPad|iPhone|iPod/
const MAC_UA = /Macintosh/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

/**
 * iPhone/iPad detection. iPadOS reports a desktop Mac user agent, so a "Mac" with a
 * touch screen is treated as an iPad.
 * @param {{ userAgent?: string, maxTouchPoints?: number }} nav
 * @returns {boolean}
 */
export function isIOSDevice(nav) {
  const ua = String(nav?.userAgent || '')
  if (IOS_UA.test(ua)) return true
  return MAC_UA.test(ua) && Number(nav?.maxTouchPoints || 0) > 1
}

/**
 * True when the app runs as an installed (home-screen) app.
 * @param {{ standalone?: boolean }} nav
 * @param {boolean} displayModeStandalone result of matchMedia('(display-mode: standalone)')
 * @returns {boolean}
 */
export function isStandaloneApp(nav, displayModeStandalone) {
  return nav?.standalone === true || displayModeStandalone === true
}

/**
 * Decides which notifications UI to show.
 * @param {{ ios: boolean, standalone: boolean, hasNotification: boolean, hasPushManager: boolean, hasServiceWorker: boolean }} env
 * @returns {string} one of SUPPORT
 */
export function resolvePushSupport({ ios, standalone, hasNotification, hasPushManager, hasServiceWorker }) {
  if (ios && !standalone) return SUPPORT.IOS_HOME_SCREEN
  if (hasNotification && hasPushManager && hasServiceWorker) return SUPPORT.SUPPORTED
  if (ios) return SUPPORT.IOS_UPDATE
  return SUPPORT.UNSUPPORTED
}

/**
 * Decodes a base64url VAPID public key into the bytes `pushManager.subscribe` expects.
 * @param {string} base64String
 * @returns {Uint8Array}
 */
export function urlBase64ToUint8Array(base64String) {
  if (typeof base64String !== 'string' || base64String.trim() === '') {
    throw new TypeError('VAPID public key is empty')
  }
  const clean = base64String.trim()
  const padding = '='.repeat((4 - (clean.length % 4)) % 4)
  const base64 = (clean + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  return Uint8Array.from(raw, (ch) => ch.charCodeAt(0))
}

/**
 * True when an existing subscription was made with the given server key (a rotated key needs a
 * fresh subscription). Unknown key (null) counts as a match — browsers that don't expose it.
 * @param {ArrayBuffer|Uint8Array|null|undefined} current `subscription.options.applicationServerKey`
 * @param {Uint8Array} expected
 * @returns {boolean}
 */
export function sameServerKey(current, expected) {
  if (!current) return true
  const a = current instanceof Uint8Array ? current : new Uint8Array(current)
  if (a.length !== expected.length) return false
  return a.every((byte, i) => byte === expected[i])
}

export const DEFAULT_PREFS = Object.freeze({
  reminders: true,
  morning: Object.freeze({ on: true, time: '08:00' }),
  evening: Object.freeze({ on: true, time: '21:00' }),
  weekly: Object.freeze({ on: true, time: '19:00' }),
})

export const SCHEDULED_KINDS = Object.freeze(['morning', 'evening', 'weekly'])

/** @param {unknown} value @returns {boolean} */
export function isValidTime(value) {
  return typeof value === 'string' && TIME_RE.test(value)
}

function normalizeSlot(raw, fallback) {
  const on = typeof raw?.on === 'boolean' ? raw.on : fallback.on
  const time = isValidTime(raw?.time) ? raw.time : fallback.time
  return { on, time }
}

/**
 * Turns whatever the server returned into a complete, valid prefs object (new object, never mutates).
 * @param {unknown} raw
 * @returns {{ reminders: boolean, morning: {on: boolean, time: string}, evening: {on: boolean, time: string}, weekly: {on: boolean, time: string} }}
 */
export function normalizePrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  return {
    reminders: typeof src.reminders === 'boolean' ? src.reminders : DEFAULT_PREFS.reminders,
    morning: normalizeSlot(src.morning, DEFAULT_PREFS.morning),
    evening: normalizeSlot(src.evening, DEFAULT_PREFS.evening),
    weekly: normalizeSlot(src.weekly, DEFAULT_PREFS.weekly),
  }
}

/**
 * Returns a new prefs object with one field changed. `kind` is 'reminders' or a scheduled kind.
 * @param {ReturnType<typeof normalizePrefs>} prefs
 * @param {string} kind
 * @param {{ on?: boolean, time?: string }} patch
 */
export function updatePref(prefs, kind, patch) {
  if (kind === 'reminders') return { ...prefs, reminders: Boolean(patch.on) }
  if (!SCHEDULED_KINDS.includes(kind)) return prefs
  const next = { ...prefs[kind], ...patch }
  if (!isValidTime(next.time)) return prefs
  return { ...prefs, [kind]: next }
}

/** The user's IANA time zone, or 'UTC' when the runtime can't tell. */
export function currentTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/**
 * Which "how to re-enable" hint fits this device.
 * @param {{ userAgent?: string, maxTouchPoints?: number }} nav
 * @returns {'ios'|'android'|'desktop'}
 */
export function platformKind(nav) {
  if (isIOSDevice(nav)) return 'ios'
  return /Android/i.test(String(nav?.userAgent || '')) ? 'android' : 'desktop'
}
