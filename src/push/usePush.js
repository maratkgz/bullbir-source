import { useState, useEffect, useCallback, useRef } from 'react'
import { SUPPORT } from './pushSupport'
import { detectPushSupport, currentPermission, getCurrentSubscription, enablePush, disablePush } from './pushClient'
import { fetchPublicKey, sendTestPush } from './pushApi'

/**
 * Push status for this device:
 *  'checking' | 'unsupported' | 'ios-home-screen' | 'ios-update' | 'not-configured' | 'load-error'
 *  | 'denied' | 'off' | 'on'
 */
export const PUSH_STATUS = Object.freeze({
  CHECKING: 'checking',
  NOT_CONFIGURED: 'not-configured',
  LOAD_ERROR: 'load-error',
  DENIED: 'denied',
  OFF: 'off',
  ON: 'on',
})

/** Resolves the initial status (no prompts, no side effects on the server). */
async function readInitialState() {
  const support = detectPushSupport()
  if (support !== SUPPORT.SUPPORTED) return { status: support, publicKey: null }
  const publicKey = await fetchPublicKey()
  if (!publicKey) return { status: PUSH_STATUS.NOT_CONFIGURED, publicKey: null }
  if (currentPermission() === 'denied') return { status: PUSH_STATUS.DENIED, publicKey }
  const subscription = currentPermission() === 'granted' ? await getCurrentSubscription() : null
  return { status: subscription ? PUSH_STATUS.ON : PUSH_STATUS.OFF, publicKey }
}

/**
 * State + actions for push on this device. Actions throw; the caller shows the error.
 * @returns {{ status: string, busy: string|null, reload: () => Promise<void>, enable: () => Promise<string>, disable: () => Promise<void>, sendTest: () => Promise<void> }}
 */
export function usePush() {
  const [status, setStatus] = useState(PUSH_STATUS.CHECKING)
  const [busy, setBusy] = useState(null) // 'enable' | 'disable' | 'test' | null
  const keyRef = useRef(null)
  const aliveRef = useRef(true)

  const reload = useCallback(async () => {
    setStatus(PUSH_STATUS.CHECKING)
    try {
      const next = await readInitialState()
      if (!aliveRef.current) return
      keyRef.current = next.publicKey
      setStatus(next.status)
    } catch {
      if (aliveRef.current) setStatus(PUSH_STATUS.LOAD_ERROR)
    }
  }, [])

  useEffect(() => {
    aliveRef.current = true
    reload()
    return () => { aliveRef.current = false }
  }, [reload])

  const run = useCallback(async (name, action) => {
    setBusy(name)
    try {
      return await action()
    } finally {
      if (aliveRef.current) setBusy(null)
    }
  }, [])

  // Called straight from the button's onClick: requestPermission must be the first await.
  const enable = useCallback(() => run('enable', async () => {
    const permission = await enablePush(keyRef.current)
    if (!aliveRef.current) return permission
    if (permission === 'granted') setStatus(PUSH_STATUS.ON)
    else if (permission === 'denied') setStatus(PUSH_STATUS.DENIED)
    return permission
  }), [run])

  const disable = useCallback(() => run('disable', async () => {
    await disablePush()
    if (aliveRef.current) setStatus(PUSH_STATUS.OFF)
  }), [run])

  const sendTest = useCallback(() => run('test', () => sendTestPush()), [run])

  return { status, busy, reload, enable, disable, sendTest }
}
