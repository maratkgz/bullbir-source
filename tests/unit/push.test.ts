import { describe, expect, it } from 'vitest'
import {
  SUPPORT, isIOSDevice, isStandaloneApp, resolvePushSupport, urlBase64ToUint8Array, sameServerKey,
  normalizePrefs, updatePref, isValidTime, platformKind, DEFAULT_PREFS,
// @ts-expect-error plain JS module without type declarations
} from '../../src/push/pushSupport.js'
// @ts-expect-error plain JS module without type declarations
import notify from '../../src/data/i18n/notify.js'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Version/17.4 Mobile/15E148 Safari/604.1'
const IPAD_DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15'
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36'

const env = (over: Record<string, boolean>) => ({
  ios: false, standalone: false, hasNotification: true, hasPushManager: true, hasServiceWorker: true, ...over,
})

describe('platform detection', () => {
  it('detects iPhone and iPadOS (desktop UA with touch), not a real Mac or Android', () => {
    expect(isIOSDevice({ userAgent: IPHONE, maxTouchPoints: 5 })).toBe(true)
    expect(isIOSDevice({ userAgent: IPAD_DESKTOP_UA, maxTouchPoints: 5 })).toBe(true)
    expect(isIOSDevice({ userAgent: IPAD_DESKTOP_UA, maxTouchPoints: 0 })).toBe(false)
    expect(isIOSDevice({ userAgent: ANDROID, maxTouchPoints: 5 })).toBe(false)
  })

  it('treats navigator.standalone or display-mode standalone as an installed app', () => {
    expect(isStandaloneApp({ standalone: true }, false)).toBe(true)
    expect(isStandaloneApp({}, true)).toBe(true)
    expect(isStandaloneApp({ standalone: false }, false)).toBe(false)
  })

  it('picks the re-enable hint per platform', () => {
    expect(platformKind({ userAgent: IPHONE })).toBe('ios')
    expect(platformKind({ userAgent: ANDROID })).toBe('android')
    expect(platformKind({ userAgent: IPAD_DESKTOP_UA, maxTouchPoints: 0 })).toBe('desktop')
  })
})

describe('resolvePushSupport', () => {
  it('asks iPhone Safari tabs to add the app to the home screen', () => {
    expect(resolvePushSupport(env({ ios: true, standalone: false }))).toBe(SUPPORT.IOS_HOME_SCREEN)
  })

  it('supports a home-screen iPhone app with the push APIs (iOS 16.4+)', () => {
    expect(resolvePushSupport(env({ ios: true, standalone: true }))).toBe(SUPPORT.SUPPORTED)
  })

  it('asks old iOS home-screen apps to update', () => {
    expect(resolvePushSupport(env({ ios: true, standalone: true, hasPushManager: false }))).toBe(SUPPORT.IOS_UPDATE)
  })

  it('needs Notification, PushManager and serviceWorker elsewhere', () => {
    expect(resolvePushSupport(env({}))).toBe(SUPPORT.SUPPORTED)
    expect(resolvePushSupport(env({ hasServiceWorker: false }))).toBe(SUPPORT.UNSUPPORTED)
    expect(resolvePushSupport(env({ hasNotification: false }))).toBe(SUPPORT.UNSUPPORTED)
  })
})

describe('urlBase64ToUint8Array', () => {
  it('decodes base64url without padding', () => {
    // "hello?" → base64 "aGVsbG8/" → base64url "aGVsbG8_"
    expect(Array.from(urlBase64ToUint8Array('aGVsbG8_'))).toEqual([104, 101, 108, 108, 111, 63])
    // "hi" → "aGk=" → unpadded "aGk"
    expect(Array.from(urlBase64ToUint8Array('aGk'))).toEqual([104, 105])
  })

  it('handles - and / variants of base64url', () => {
    expect(Array.from(urlBase64ToUint8Array('-_8'))).toEqual([251, 255])
  })

  it('rejects an empty key', () => {
    expect(() => urlBase64ToUint8Array('')).toThrow(TypeError)
  })
})

describe('sameServerKey', () => {
  const key = new Uint8Array([1, 2, 3])
  it('matches identical bytes (ArrayBuffer or Uint8Array) and unknown keys', () => {
    expect(sameServerKey(new Uint8Array([1, 2, 3]).buffer, key)).toBe(true)
    expect(sameServerKey(new Uint8Array([1, 2, 3]), key)).toBe(true)
    expect(sameServerKey(null, key)).toBe(true)
  })
  it('detects a rotated key', () => {
    expect(sameServerKey(new Uint8Array([1, 2, 4]), key)).toBe(false)
    expect(sameServerKey(new Uint8Array([1, 2]), key)).toBe(false)
  })
})

describe('preferences', () => {
  it('validates HH:MM times', () => {
    expect(isValidTime('08:00')).toBe(true)
    expect(isValidTime('23:59')).toBe(true)
    expect(isValidTime('24:00')).toBe(false)
    expect(isValidTime('8:00')).toBe(false)
    expect(isValidTime(null)).toBe(false)
  })

  it('fills missing or invalid fields with defaults', () => {
    expect(normalizePrefs(null)).toEqual(DEFAULT_PREFS)
    const p = normalizePrefs({ reminders: false, morning: { on: false, time: '07:30' }, evening: { time: 'bad' } })
    expect(p.reminders).toBe(false)
    expect(p.morning).toEqual({ on: false, time: '07:30' })
    expect(p.evening).toEqual(DEFAULT_PREFS.evening)
    expect(p.weekly).toEqual(DEFAULT_PREFS.weekly)
  })

  it('updates immutably and ignores invalid changes', () => {
    const base = normalizePrefs({})
    const next = updatePref(base, 'morning', { time: '06:45' })
    expect(next.morning.time).toBe('06:45')
    expect(base.morning.time).toBe(DEFAULT_PREFS.morning.time)
    expect(next).not.toBe(base)
    expect(updatePref(base, 'morning', { time: '' })).toBe(base)
    expect(updatePref(base, 'unknown', { on: false })).toBe(base)
    expect(updatePref(base, 'reminders', { on: false }).reminders).toBe(false)
  })
})

describe('notify translations', () => {
  it('has the same keys in en, kg and ru, all non-empty', () => {
    const en = Object.keys(notify.en).sort()
    expect(Object.keys(notify.kg).sort()).toEqual(en)
    expect(Object.keys(notify.ru).sort()).toEqual(en)
    for (const lang of ['en', 'kg', 'ru']) {
      for (const value of Object.values(notify[lang])) expect(String(value).trim()).not.toBe('')
    }
  })

  it('writes Kyrgyz with real ң ү ө', () => {
    const kg = Object.values(notify.kg).join(' ')
    expect(kg).toMatch(/[ңүө]/)
  })
})
