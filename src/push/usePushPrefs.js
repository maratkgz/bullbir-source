import { useState, useEffect, useCallback, useRef } from 'react'
import { normalizePrefs, updatePref, currentTimeZone } from './pushSupport'
import { fetchPrefs, savePrefs } from './pushApi'

const SAVE_DEBOUNCE_MS = 700

/**
 * Notification preferences from the server, saved (debounced) on every change.
 * @param {{ enabled: boolean, onSaved: () => void, onError: (err: unknown) => void }} options
 */
export function usePushPrefs({ enabled, onSaved, onError }) {
  const [prefs, setPrefs] = useState(null)
  const [status, setStatus] = useState('idle') // 'idle' | 'loading' | 'ready' | 'error'
  const timerRef = useRef(null)
  const pendingRef = useRef(null)
  const prefsRef = useRef(null)
  const callbacksRef = useRef({ onSaved, onError })
  callbacksRef.current = { onSaved, onError }

  const load = useCallback(async () => {
    setStatus('loading')
    try {
      const loaded = normalizePrefs(await fetchPrefs())
      prefsRef.current = loaded
      setPrefs(loaded)
      setStatus('ready')
    } catch {
      setStatus('error')
    }
  }, [])

  useEffect(() => {
    if (enabled) load()
  }, [enabled, load])

  const flush = useCallback(async () => {
    clearTimeout(timerRef.current)
    timerRef.current = null
    const next = pendingRef.current
    pendingRef.current = null
    if (!next) return
    try {
      await savePrefs(next, currentTimeZone())
      callbacksRef.current.onSaved()
    } catch (err) {
      callbacksRef.current.onError(err)
    }
  }, [])

  // Save whatever is still pending when the card goes away (tab switch, navigation).
  useEffect(() => () => { flush() }, [flush])

  const change = useCallback((kind, patch) => {
    const prev = prefsRef.current
    if (!prev) return
    const next = updatePref(prev, kind, patch)
    if (next === prev) return
    prefsRef.current = next
    setPrefs(next)
    pendingRef.current = next
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(flush, SAVE_DEBOUNCE_MS)
  }, [flush])

  return { prefs, status, reload: load, change }
}
