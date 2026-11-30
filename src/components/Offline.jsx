import SplashLogo from './ui/SplashLogo'
import { useLang } from '../context/LangContext'

/**
 * Shown when the browser goes offline. Same ECG as the loading screen: offline it is a flat
 * grey line with "No connection"; when the network returns the heartbeat comes back.
 */
export default function Offline() {
  const { t } = useLang()
  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 'var(--z-splash)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        padding: 'var(--space-5)',
        gap: 'var(--space-3)',
        background: 'var(--gradient-hero)',
        color: '#fff',
      }}
    >
      <SplashLogo />
      <p style={{ color: '#9ca3c4', maxWidth: 400 }}>{t('offline.subtitle')}</p>
    </div>
  )
}
