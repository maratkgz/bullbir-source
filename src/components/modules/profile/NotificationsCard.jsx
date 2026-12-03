import { useCallback } from 'react'
import { motion } from 'framer-motion'
import { Bell, BellOff, Send, Share, SquarePlus, Smartphone } from 'lucide-react'
import { useLang } from '../../../context/LangContext'
import { useToast } from '../../ui/Toast'
import Icon from '../../ui/Icon'
import { usePush, PUSH_STATUS } from '../../../push/usePush'
import { usePushPrefs } from '../../../push/usePushPrefs'
import { SUPPORT, SCHEDULED_KINDS, platformKind, currentTimeZone } from '../../../push/pushSupport'

const BTN_STYLE = { minHeight: 44 }
const MUTED_TEXT = { fontSize: 'var(--text-sm)', margin: 0 }
const ROW_STYLE = { display: 'flex', flexWrap: 'wrap', gap: 8 }

/** Same look as Profile's toggles (prof-toggle CSS), with an accessible name. */
function Switch({ on, onChange, label }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className={`prof-toggle ${on ? 'on' : ''}`}>
      <motion.span className="prof-toggle-thumb" animate={{ x: on ? 20 : 2 }}
        transition={{ type: 'spring', stiffness: 500, damping: 35 }} />
    </button>
  )
}

function PrefRow({ label, sub, on, onToggle, time, onTime, timeLabel }) {
  return (
    <div className="prof-trow">
      <div className="prof-trow-text">
        <span className="prof-trow-label">{label}</span>
        <span className="prof-trow-sub">{sub}</span>
      </div>
      {onTime && (
        <input type="time" className="input" aria-label={`${label}: ${timeLabel}`} value={time} disabled={!on}
          onChange={(e) => onTime(e.target.value)}
          style={{ width: 'auto', minHeight: 44, opacity: on ? 1 : 0.5 }} />
      )}
      <Switch on={on} onChange={onToggle} label={label} />
    </div>
  )
}

function IosHomeScreenSteps({ t }) {
  const steps = [[Share, 'notify.ios.step1'], [SquarePlus, 'notify.ios.step2'], [Smartphone, 'notify.ios.step3']]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <strong>{t('notify.ios.title')}</strong>
      <ol style={{ margin: 0, paddingLeft: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 10 }}>
        {steps.map(([icon, key], i) => (
          <li key={key} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="prof-badge muted" style={{ minWidth: 28, justifyContent: 'center' }}>{i + 1}</span>
            <Icon icon={icon} size={18} />
            <span>{t(key)}</span>
          </li>
        ))}
      </ol>
      <p className="text-muted" style={MUTED_TEXT}>{t('notify.ios.note')}</p>
    </div>
  )
}

function DeniedHelp({ t, onRecheck }) {
  const kind = platformKind(typeof navigator === 'undefined' ? {} : navigator)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <strong>{t('notify.denied.title')}</strong>
      <p className="text-muted" style={MUTED_TEXT}>{t(`notify.denied.${kind}`)}</p>
      <button type="button" className="btn btn-secondary" style={BTN_STYLE} onClick={onRecheck}>{t('notify.denied.recheck')}</button>
    </div>
  )
}

const PREF_LABELS = {
  morning: ['notify.prefs.morning', 'notify.prefs.morningSub'],
  evening: ['notify.prefs.evening', 'notify.prefs.eveningSub'],
  weekly: ['notify.prefs.weekly', 'notify.prefs.weeklySub'],
}

function PrefsSection({ t, onError }) {
  const toast = useToast()
  const onSaved = useCallback(() => toast.success(t('notify.prefs.saved'), 1500), [toast, t])
  const { prefs, status, reload, change } = usePushPrefs({ enabled: true, onSaved, onError })

  if (status === 'loading' || status === 'idle') {
    return <div style={{ display: 'flex', justifyContent: 'center', padding: 16 }}><span className="spinner" /></div>
  }
  if (status === 'error' || !prefs) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <p className="text-muted" style={MUTED_TEXT}>{t('notify.prefs.loadError')}</p>
        <button type="button" className="btn btn-secondary" style={BTN_STYLE} onClick={reload}>{t('common.retry')}</button>
      </div>
    )
  }
  return (
    <div>
      <span className="prof-card-title">{t('notify.prefs.title')}</span>
      <PrefRow label={t('notify.prefs.reminders')} sub={t('notify.prefs.remindersSub')} on={prefs.reminders}
        onToggle={(on) => change('reminders', { on })} />
      {SCHEDULED_KINDS.map((kind) => (
        <PrefRow key={kind} label={t(PREF_LABELS[kind][0])} sub={t(PREF_LABELS[kind][1])}
          on={prefs[kind].on} onToggle={(on) => change(kind, { on })}
          time={prefs[kind].time} onTime={(time) => change(kind, { time })} timeLabel={t('notify.prefs.time')} />
      ))}
      <p className="prof-field-hint" style={{ marginTop: 10 }}>{t('notify.prefs.tz', { tz: currentTimeZone() })}</p>
    </div>
  )
}

const STATIC_MESSAGES = {
  [SUPPORT.UNSUPPORTED]: 'notify.push.unsupported',
  [SUPPORT.IOS_UPDATE]: 'notify.push.iosUpdate',
  [PUSH_STATUS.NOT_CONFIGURED]: 'notify.push.soon',
}

/** Profile → Notifications: Web Push on this device + what to be reminded about. */
export default function NotificationsCard() {
  const { t, tError } = useLang()
  const toast = useToast()
  const { status, busy, reload, enable, disable, sendTest } = usePush()

  const showError = useCallback((err, fallbackKey) => {
    const code = typeof err?.code === 'string' ? err.code : ''
    if (code === 'notify/no-sw') toast.error(t('notify.push.noSw'))
    else if (code.startsWith('auth/')) toast.error(tError(err))
    else toast.error(t(fallbackKey))
  }, [toast, t, tError])

  const onEnable = async () => {
    try {
      const permission = await enable()
      if (permission === 'granted') toast.success(t('notify.push.enabled'))
      else if (permission === 'default') toast.info(t('notify.push.dismissed'))
    } catch (err) {
      showError(err, 'notify.push.failed')
    }
  }

  const onDisable = async () => {
    try {
      await disable()
      toast.success(t('notify.push.disabled'))
    } catch (err) {
      showError(err, 'notify.push.failed')
    }
  }

  const onTest = async () => {
    try {
      await sendTest()
      toast.success(t('notify.push.testSent'))
    } catch (err) {
      showError(err, 'notify.push.failed')
    }
  }

  const onPrefsError = useCallback((err) => showError(err, 'notify.prefs.loadError'), [showError])

  return (
    <>
      <div className="card prof-card-inner">
        <span className="prof-card-title">{t('notify.push.title')}</span>
        <p className="text-muted" style={MUTED_TEXT}>{t('notify.push.intro')}</p>

        {status === PUSH_STATUS.CHECKING && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="spinner" /><span className="text-muted" style={MUTED_TEXT}>{t('notify.push.checking')}</span>
          </div>
        )}
        {STATIC_MESSAGES[status] && <p style={MUTED_TEXT}>{t(STATIC_MESSAGES[status])}</p>}
        {status === SUPPORT.IOS_HOME_SCREEN && <IosHomeScreenSteps t={t} />}
        {status === PUSH_STATUS.DENIED && <DeniedHelp t={t} onRecheck={reload} />}
        {status === PUSH_STATUS.LOAD_ERROR && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <p className="text-muted" style={MUTED_TEXT}>{t('notify.push.loadError')}</p>
            <button type="button" className="btn btn-secondary" style={BTN_STYLE} onClick={reload}>{t('common.retry')}</button>
          </div>
        )}

        {status === PUSH_STATUS.OFF && (
          <>
            <p style={MUTED_TEXT}><Icon icon={BellOff} size="1em" /> {t('notify.push.off')}</p>
            <button type="button" className="btn btn-primary btn-block" style={BTN_STYLE} onClick={onEnable} disabled={busy !== null}>
              {busy === 'enable' ? <span className="spinner" /> : <><Icon icon={Bell} size={18} /> {t('notify.push.enable')}</>}
            </button>
          </>
        )}

        {status === PUSH_STATUS.ON && (
          <>
            <p style={MUTED_TEXT}><span className="prof-badge success"><Icon icon={Bell} size="1em" /> {t('notify.push.on')}</span></p>
            <div style={ROW_STYLE}>
              <button type="button" className="btn btn-secondary" style={{ ...BTN_STYLE, flex: '1 1 160px' }} onClick={onTest} disabled={busy !== null}>
                {busy === 'test' ? <span className="spinner" /> : <><Icon icon={Send} size={18} /> {t('notify.push.test')}</>}
              </button>
              <button type="button" className="btn btn-ghost" style={{ ...BTN_STYLE, flex: '1 1 120px' }} onClick={onDisable} disabled={busy !== null}>
                {busy === 'disable' ? <span className="spinner" /> : t('notify.push.disable')}
              </button>
            </div>
          </>
        )}
      </div>

      {status === PUSH_STATUS.ON && (
        <div className="card prof-card-inner">
          <PrefsSection t={t} onError={onPrefsError} />
        </div>
      )}
    </>
  )
}
