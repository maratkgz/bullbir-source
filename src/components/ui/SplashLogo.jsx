import { useOnlineStatus } from '../../hooks/useOnlineStatus'
import { useLang } from '../../context/LangContext'
import './SplashLogo.css'

// Loading screen: the logo beats like a heart while an ECG trace runs underneath, as on a
// hospital monitor. No internet → the line goes flat (and grey) with a short note.
const SIZE = 120
const PERIOD = 80 // one heartbeat in SVG units; the trace scrolls by exactly one period per beat
const BEATS = 5
const MID = 30

/** One PQRST complex: flat, small P bump, Q dip, tall R spike, S dip, T wave, flat. */
function beat(x0) {
  const p = (dx, dy) => `${x0 + dx},${MID + dy}`
  return [
    p(0, 0), p(22, 0), p(26, -4), p(30, 0), p(36, 0),
    p(39, 4), p(43, -24), p(47, 12), p(50, 0),
    p(58, 0), p(63, -7), p(68, 0), p(80, 0),
  ].join(' ')
}

const TRACE = Array.from({ length: BEATS }, (_, i) => beat(i * PERIOD)).join(' ')
const WIDTH = PERIOD * (BEATS - 1)

export default function SplashLogo() {
  const online = useOnlineStatus()
  const { t } = useLang()

  return (
    <div className={`ecg${online ? '' : ' ecg--flat'}`}>
      <img className="ecg-logo" src="/logo.png" width={SIZE} height={SIZE} alt="BullBir" />

      <svg className="ecg-monitor" viewBox={`0 0 ${WIDTH} 60`} preserveAspectRatio="none" aria-hidden="true">
        <defs>
          {/* Fade both ends, like the edge of a monitor screen. */}
          <linearGradient id="ecg-fade" x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor="#fff" stopOpacity="0" />
            <stop offset="0.18" stopColor="#fff" stopOpacity="1" />
            <stop offset="0.82" stopColor="#fff" stopOpacity="1" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
          {/* userSpaceOnUse: a flat line has a zero-height box, which would mask it away. */}
          <mask id="ecg-mask" maskUnits="userSpaceOnUse" x="0" y="0" width={WIDTH} height="60">
            <rect width={WIDTH} height="60" fill="url(#ecg-fade)" />
          </mask>
        </defs>
        <g mask="url(#ecg-mask)">
          {online
            ? <polyline className="ecg-trace" points={TRACE} />
            : <line className="ecg-trace" x1="0" y1={MID} x2={WIDTH} y2={MID} />}
        </g>
      </svg>

      <p className="ecg-status" role="status" aria-live="polite">
        {online ? '' : t('splash.offline')}
      </p>
    </div>
  )
}
