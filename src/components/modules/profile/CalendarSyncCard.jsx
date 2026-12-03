import { useState } from 'react'
import { CalendarPlus, Copy, RotateCcw } from 'lucide-react'
import { useLang } from '../../../context/LangContext'
import { useToast } from '../../ui/Toast'
import Icon from '../../ui/Icon'
import { fetchCalendarLink, resetCalendarLink } from '../../../push/pushApi'

const BTN_STYLE = { minHeight: 44 }
const MUTED_TEXT = { fontSize: 'var(--text-sm)', margin: 0 }

/** Copies text; falls back to a hidden textarea + execCommand for older/iOS browsers. */
async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Permission or lost user gesture — try the legacy path below.
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  } finally {
    document.body.removeChild(area)
  }
  return ok
}

/** Profile → Notifications: subscribe to BullBir tasks/reminders as a read-only ICS calendar. */
export default function CalendarSyncCard() {
  const { t, tError } = useLang()
  const toast = useToast()
  const [link, setLink] = useState(null) // { url, webcal }
  const [busy, setBusy] = useState(null) // 'connect' | 'copy' | 'reset' | null
  const [opened, setOpened] = useState(false)
  const [manualCopy, setManualCopy] = useState(false)

  const showError = (err) => {
    const code = typeof err?.code === 'string' ? err.code : ''
    toast.error(code.startsWith('auth/') && code !== 'auth/internal' ? tError(err) : t('notify.cal.failed'))
  }

  const withLink = async (name, action) => {
    setBusy(name)
    try {
      const current = link || await fetchCalendarLink()
      setLink(current)
      await action(current)
    } catch (err) {
      showError(err)
    } finally {
      setBusy(null)
    }
  }

  const onConnect = () => withLink('connect', async ({ webcal }) => {
    setOpened(true)
    window.location.href = webcal
  })

  const onCopy = () => withLink('copy', async ({ url }) => {
    const ok = await copyText(url)
    setManualCopy(!ok)
    if (ok) toast.success(t('notify.cal.copied'))
  })

  const onReset = async () => {
    if (!window.confirm(t('notify.cal.resetConfirm'))) return
    setBusy('reset')
    try {
      setLink(await resetCalendarLink())
      setOpened(false)
      toast.success(t('notify.cal.resetDone'))
    } catch (err) {
      showError(err)
    } finally {
      setBusy(null)
    }
  }

  const disabled = busy !== null
  return (
    <div className="card prof-card-inner">
      <span className="prof-card-title">{t('notify.cal.title')}</span>
      <p className="text-muted" style={MUTED_TEXT}>{t('notify.cal.intro')}</p>

      <button type="button" className="btn btn-primary btn-block" style={BTN_STYLE} onClick={onConnect} disabled={disabled}>
        {busy === 'connect' ? <span className="spinner" /> : <><Icon icon={CalendarPlus} size={18} /> {t('notify.cal.connect')}</>}
      </button>
      {opened && link && (
        <a href={link.webcal} className="btn btn-ghost btn-block" style={BTN_STYLE}>{t('notify.cal.openAgain')}</a>
      )}

      <button type="button" className="btn btn-secondary btn-block" style={BTN_STYLE} onClick={onCopy} disabled={disabled}>
        {busy === 'copy' ? <span className="spinner" /> : <><Icon icon={Copy} size={18} /> {t('notify.cal.copy')}</>}
      </button>
      <p className="prof-field-hint" style={{ margin: 0 }}>{t('notify.cal.copyHint')}</p>
      {manualCopy && link && (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 'var(--text-sm)' }}>
          {t('notify.cal.copyManual')}
          <input className="input" readOnly value={link.url} onFocus={(e) => e.target.select()} style={{ minHeight: 44 }} />
        </label>
      )}

      <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <strong style={{ fontSize: 'var(--text-sm)' }}>{t('notify.cal.alertsTitle')}</strong>
        <p className="text-muted" style={MUTED_TEXT}>{t('notify.cal.alerts')}</p>
        <p className="text-muted" style={MUTED_TEXT}>{t('notify.cal.sync')}</p>
      </div>

      <button type="button" className="btn btn-ghost" style={{ ...BTN_STYLE, alignSelf: 'flex-start' }} onClick={onReset} disabled={disabled}>
        {busy === 'reset' ? <span className="spinner" /> : <><Icon icon={RotateCcw} size={18} /> {t('notify.cal.reset')}</>}
      </button>
    </div>
  )
}
