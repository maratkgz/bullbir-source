/* BullBir Web Push handlers — loaded into the Workbox service worker via importScripts('push-sw.js'). */
/* eslint-env serviceworker */

const BULLBIR_ICON = '/icon-192.png'
const DEFAULT_TITLE = 'BullBir'

/** Payload `{ title, body, url, tag }`; tolerates plain text or broken JSON. */
function readPushPayload(event) {
  if (!event.data) return {}
  try {
    const data = event.data.json()
    return data && typeof data === 'object' ? data : { body: String(data) }
  } catch {
    try {
      return { body: event.data.text() }
    } catch {
      return {}
    }
  }
}

/** Only same-origin paths are opened; anything else falls back to the app root. */
function safeTargetUrl(raw) {
  try {
    const url = new URL(typeof raw === 'string' && raw ? raw : '/', self.location.origin)
    return url.origin === self.location.origin ? url.href : self.location.origin + '/'
  } catch {
    return self.location.origin + '/'
  }
}

self.addEventListener('push', (event) => {
  const payload = readPushPayload(event)
  const title = typeof payload.title === 'string' && payload.title ? payload.title : DEFAULT_TITLE
  const options = {
    body: typeof payload.body === 'string' ? payload.body : '',
    icon: BULLBIR_ICON,
    badge: BULLBIR_ICON,
    data: { url: safeTargetUrl(payload.url) },
  }
  if (typeof payload.tag === 'string' && payload.tag) options.tag = payload.tag
  event.waitUntil(self.registration.showNotification(title, options))
})

async function focusOrOpen(targetUrl) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  const existing = windows.find((client) => new URL(client.url).origin === self.location.origin)
  if (existing) {
    try {
      const focused = await existing.focus()
      if (focused.url !== targetUrl && 'navigate' in focused) await focused.navigate(targetUrl)
      return
    } catch {
      // Uncontrolled or detached window: open a fresh one instead.
    }
  }
  if (self.clients.openWindow) await self.clients.openWindow(targetUrl)
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const targetUrl = safeTargetUrl(event.notification.data && event.notification.data.url)
  event.waitUntil(focusOrOpen(targetUrl))
})
