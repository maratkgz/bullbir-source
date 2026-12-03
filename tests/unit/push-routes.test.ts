// Route-level behaviour that needs no Firestore: not-configured answers, the cron secret, the
// Origin rule for dispatch, and the calendar feed's 404 for malformed tokens.
import webpush from 'web-push'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resetEnvForTests } from '../../server/env.js'
import type { ApiRequest, ApiResponse } from '../../server/http.js'
import { captureLogs } from '../../server/log.js'
import { MemoryRateLimiter } from '../../server/rateLimit.js'
import { createHandler } from '../../server/router.js'
import { routes } from '../../server/routes/index.js'

const ORIGIN = 'http://localhost:5173'
const SECRET = 'c'.repeat(40)
const vapid = webpush.generateVAPIDKeys()

const BASE_ENV: Record<string, string> = {
  FIREBASE_PROJECT_ID: 'demo-bullbir',
  APP_ORIGINS: ORIGIN,
  AUTH_PEPPER: Buffer.alloc(32, 9).toString('base64'),
  FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
  FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
}
const PUSH_ENV: Record<string, string> = {
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_SUBJECT: 'mailto:ops@bullbir.com',
  CRON_SECRET: SECRET,
}
const KEYS = [...Object.keys(BASE_ENV), ...Object.keys(PUSH_ENV), 'VERCEL', 'VERCEL_ENV']

type Res = { statusCode: number; headers: Record<string, string>; body: string }

function req(method: string, url: string, headers: Record<string, string> = {}): ApiRequest {
  const lower = Object.fromEntries(Object.entries({ 'x-vercel-forwarded-for': '198.51.100.20', ...headers }).map(([k, v]) => [k.toLowerCase(), v]))
  return { method, url, headers: lower, socket: { remoteAddress: '198.51.100.20' } } as unknown as ApiRequest
}

async function call(method: string, url: string, headers: Record<string, string> = {}): Promise<{ res: Res; json: Record<string, unknown> }> {
  const state: Res = { statusCode: 0, headers: {}, body: '' }
  const res = Object.assign(state, {
    setHeader(n: string, v: string) { state.headers[n.toLowerCase()] = String(v) },
    end(chunk?: string) { state.body = chunk ?? '' },
  }) as unknown as ApiResponse
  await createHandler(routes, { limiter: () => limiter })(req(method, url, headers), res)
  return { res: state, json: state.body ? JSON.parse(state.body) as Record<string, unknown> : {} }
}

let saved: Record<string, string | undefined>
let limiter: MemoryRateLimiter
let restoreLogs: () => void
let logs: string[]

beforeAll(() => { saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]])) })
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  resetEnvForTests()
})
beforeEach(() => {
  for (const k of KEYS) delete process.env[k]
  Object.assign(process.env, BASE_ENV, { VERCEL: '1' })
  resetEnvForTests()
  limiter = new MemoryRateLimiter()
  logs = []
  restoreLogs = captureLogs((l) => logs.push(l))
})
afterEach(() => restoreLogs())

function withPush() {
  Object.assign(process.env, PUSH_ENV)
  resetEnvForTests()
}

describe('push routes without configuration', () => {
  it('push/key → 503 push/not-configured, and the server still boots', async () => {
    const { res, json } = await call('GET', '/api/auth/push/key')
    expect(res.statusCode).toBe(503)
    expect(json.code).toBe('push/not-configured')
    expect((json.error as { code: string }).code).toBe('push/not-configured')
    expect((await call('GET', '/api/auth/health')).res.statusCode).toBe(200)
  })

  it('dispatch → 503 when VAPID or CRON_SECRET is missing', async () => {
    expect((await call('GET', '/api/auth/push/dispatch', { authorization: `Bearer ${SECRET}` })).res.statusCode).toBe(503)
    Object.assign(process.env, { ...PUSH_ENV, CRON_SECRET: 'too-short' })
    resetEnvForTests()
    expect((await call('GET', '/api/auth/push/dispatch', { authorization: 'Bearer too-short' })).res.statusCode).toBe(503)
  })
})

describe('push routes with configuration', () => {
  it('push/key returns the public key without a session', async () => {
    withPush()
    const { res, json } = await call('GET', '/api/auth/push/key')
    expect(res.statusCode).toBe(200)
    expect(json).toEqual({ publicKey: vapid.publicKey })
  })

  it('dispatch rejects a missing or wrong bearer secret, and never logs it', async () => {
    withPush()
    expect((await call('GET', '/api/auth/push/dispatch')).res.statusCode).toBe(401)
    expect((await call('GET', '/api/auth/push/dispatch', { authorization: `Bearer ${'x'.repeat(40)}` })).res.statusCode).toBe(401)
    expect(logs.join('\n')).not.toContain('x'.repeat(40))
  })

  it('POST dispatch still needs an allowed Origin; HEAD is not answered', async () => {
    withPush()
    const noOrigin = await call('POST', '/api/auth/push/dispatch', { authorization: `Bearer ${SECRET}` })
    expect((noOrigin.json.error as { code: string }).code).toBe('origin_rejected')
    expect((await call('HEAD', '/api/auth/push/dispatch')).res.statusCode).toBe(405)
  })

  it('session routes need a session', async () => {
    withPush()
    for (const path of ['push/subscribe', 'push/unsubscribe', 'push/prefs', 'push/test', 'calendar/token', 'calendar/token/reset']) {
      const { res } = await call('POST', `/api/auth/${path}`, { origin: ORIGIN, 'content-type': 'application/json' })
      expect([401, 503]).toContain(res.statusCode)
    }
  })
})

describe('calendar feed', () => {
  it('malformed or missing token → 404 without touching storage, token never logged', async () => {
    const bad = 'not-a-token-' + 'z'.repeat(20)
    expect((await call('GET', `/api/auth/calendar/feed?token=${bad}`)).res.statusCode).toBe(404)
    expect((await call('GET', '/api/auth/calendar/feed')).res.statusCode).toBe(404)
    expect(logs.join('\n')).not.toContain(bad)
  })
})
