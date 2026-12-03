// Browser side of Web Push: support detection, subscribe/unsubscribe against the service worker.
import {
  SUPPORT, isIOSDevice, isStandaloneApp, resolvePushSupport, urlBase64ToUint8Array, sameServerKey, currentTimeZone,
} from './pushSupport'
import { saveSubscription, removeSubscription } from './pushApi'

const SW_READY_TIMEOUT_MS = 10 * 1000

/** Error with a `notify.*`-style code the UI can translate. */
function pushError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

/** @returns {string} one of SUPPORT for the current browser */
export function detectPushSupport() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return SUPPORT.UNSUPPORTED
  const displayStandalone = typeof window.matchMedia === 'function'
    && window.matchMedia('(display-mode: standalone)').matches
  return resolvePushSupport({
    ios: isIOSDevice(navigator),
    standalone: isStandaloneApp(navigator, displayStandalone),
    hasNotification: 'Notification' in window,
    hasPushManager: 'PushManager' in window,
    hasServiceWorker: 'serviceWorker' in navigator,
  })
}

/** @returns {NotificationPermission} 'default' | 'granted' | 'denied' */
export function currentPermission() {
  return typeof Notification === 'undefined' ? 'default' : Notification.permission
}

/** The active service worker registration (rejects if none becomes ready, e.g. in dev without a SW). */
export async function getRegistration() {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(pushError('notify/no-sw', 'Service worker is not ready')), SW_READY_TIMEOUT_MS)
  })
  try {
    return await Promise.race([navigator.serviceWorker.ready, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** @returns {Promise<PushSubscription|null>} */
export async function getCurrentSubscription() {
  if (!('serviceWorker' in navigator)) return null
  const reg = await navigator.serviceWorker.getRegistration()
  return reg ? reg.pushManager.getSubscription() : null
}

/**
 * Full enable flow. MUST start from a user tap: the permission prompt is the first await (iOS rule).
 * Re-uses an existing subscription (re-sent to the server to refresh it) unless the server key changed.
 * @param {string} publicKey VAPID public key (fetched beforehand, so nothing delays the prompt)
 * @returns {Promise<'granted'|'denied'|'default'>}
 */
export async function enablePush(publicKey) {
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return permission

  const appKey = urlBase64ToUint8Array(publicKey)
  const reg = await getRegistration()
  let subscription = await reg.pushManager.getSubscription()
  if (subscription && !sameServerKey(subscription.options?.applicationServerKey, appKey)) {
    await subscription.unsubscribe()
    subscription = null
  }
  if (!subscription) {
    subscription = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey })
  }
  await saveSubscription(subscription.toJSON(), currentTimeZone())
  return permission
}

/** Unsubscribes this browser locally and on the server (server call runs even if the local one fails). */
export async function disablePush() {
  const subscription = await getCurrentSubscription()
  if (!subscription) return
  const { endpoint } = subscription
  let localError = null
  try {
    await subscription.unsubscribe()
  } catch (err) {
    localError = err
  }
  await removeSubscription(endpoint)
  if (localError) throw localError
}
