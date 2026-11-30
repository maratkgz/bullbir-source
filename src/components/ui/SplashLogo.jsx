import { motion, useReducedMotion } from 'framer-motion'

// Loading-screen logo: the logo assembles from a 3×3 grid (like the Mandala); the top row
// ("BULL") fades in from above, the tiles holding the "1" drop in from below with a spring,
// then the logo breathes while a ring fills and soft pulses spread out.
const SIZE = 120
const TILE = SIZE / 3
const RING = SIZE + 48
const RADIUS = RING / 2 - 4
const ASSEMBLED_AT = 0.85 // seconds until the last tile lands

const TILES = Array.from({ length: 9 }, (_, i) => ({ row: Math.floor(i / 3), col: i % 3 }))

/** Where each tile flies in from: top row from above, the "1" column from below, the rest from the sides. */
function tileFrom({ row, col }) {
  if (row === 0) return { x: 0, y: -46, rotate: 0 }
  if (col === 1) return { x: 0, y: 70, rotate: 0 }
  return { x: col === 0 ? -60 : 60, y: row === 1 ? 0 : 30, rotate: col === 0 ? -14 : 14 }
}

function tileDelay({ row, col }) {
  if (row === 0) return 0.05 + col * 0.06 // "BULL" first
  if (col === 1) return 0.38 + row * 0.08 // then the "1" stamps in
  return 0.18 + row * 0.06
}

const CORNER = SIZE * 0.26

/** Rounded logo corners live on the corner tiles, so tiles stay visible while flying in. */
function tileRadius({ row, col }) {
  const r = (on) => (on ? `${CORNER}px` : '0')
  return `${r(row === 0 && col === 0)} ${r(row === 0 && col === 2)} ${r(row === 2 && col === 2)} ${r(row === 2 && col === 0)}`
}

function Tile({ row, col }) {
  const from = tileFrom({ row, col })
  const isOne = col === 1 && row > 0
  return (
    <motion.div
      style={{
        position: 'absolute', left: col * TILE, top: row * TILE, width: TILE, height: TILE,
        borderRadius: tileRadius({ row, col }),
        backgroundImage: 'url(/logo.png)', backgroundSize: `${SIZE}px ${SIZE}px`,
        backgroundPosition: `${-col * TILE}px ${-row * TILE}px`,
      }}
      initial={{ opacity: 0, ...from }}
      animate={{ opacity: 1, x: 0, y: 0, rotate: 0 }}
      transition={isOne
        ? { delay: tileDelay({ row, col }), type: 'spring', stiffness: 420, damping: 14 }
        : { delay: tileDelay({ row, col }), duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
    />
  )
}

function Pulses() {
  return [0, 1].map((i) => (
    <motion.span
      key={i}
      aria-hidden="true"
      style={{
        position: 'absolute', inset: 0, margin: 'auto', width: SIZE, height: SIZE,
        borderRadius: SIZE * 0.3, border: '2px solid rgba(140, 82, 255, 0.55)',
      }}
      initial={{ scale: 1, opacity: 0 }}
      animate={{ scale: [1, 1.7], opacity: [0.5, 0] }}
      transition={{ delay: ASSEMBLED_AT + i * 0.6, duration: 1.4, repeat: Infinity, ease: 'easeOut' }}
    />
  ))
}

function ChargeRing() {
  return (
    <svg width={RING} height={RING} viewBox={`0 0 ${RING} ${RING}`} aria-hidden="true"
      style={{ position: 'absolute', inset: 0, margin: 'auto', transform: 'rotate(-90deg)' }}>
      <circle cx={RING / 2} cy={RING / 2} r={RADIUS} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="3" />
      <motion.circle
        cx={RING / 2} cy={RING / 2} r={RADIUS} fill="none"
        stroke="#8c52ff" strokeWidth="3" strokeLinecap="round"
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ delay: 0.3, duration: 1.4, ease: [0.4, 0, 0.2, 1] }}
      />
    </svg>
  )
}

export default function SplashLogo() {
  const reduce = useReducedMotion()

  if (reduce) {
    return <img src="/logo.png" width={SIZE} height={SIZE} alt="BullBir" style={{ borderRadius: SIZE * 0.26 }} />
  }

  return (
    <div style={{ position: 'relative', width: RING, height: RING }} role="img" aria-label="BullBir">
      <Pulses />
      <ChargeRing />
      <motion.div
        style={{
          position: 'absolute', inset: 0, margin: 'auto', width: SIZE, height: SIZE,
          borderRadius: CORNER,
        }}
        animate={{ scale: [1, 1.045, 1] }}
        transition={{ delay: ASSEMBLED_AT + 0.1, duration: 1.6, repeat: Infinity, ease: 'easeInOut' }}
      >
        {TILES.map((tile) => <Tile key={`${tile.row}-${tile.col}`} {...tile} />)}
        {/* Once the tiles have landed, the whole logo fades in on top: no hairline seams. */}
        <motion.img
          src="/logo.png" alt="" width={SIZE} height={SIZE}
          style={{ position: 'absolute', inset: 0, borderRadius: CORNER, display: 'block' }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: ASSEMBLED_AT, duration: 0.2 }}
        />
      </motion.div>
    </div>
  )
}
