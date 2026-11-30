import { useState } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import SplashLogo from './SplashLogo'
import { useLang } from '../../context/LangContext'
import { pickSplashQuote } from '../../data/splashQuotes'

const WORD_START = 0.55 // the quote starts appearing while the logo assembles
const WORD_STEP = 0.06

/** The quote appears word by word. */
function Quote({ text }) {
  const reduce = useReducedMotion()
  const style = {
    color: 'rgba(255,255,255,0.78)', fontSize: 'var(--text-base)', textAlign: 'center',
    maxWidth: '32ch', lineHeight: 1.5, fontStyle: 'italic',
  }
  if (reduce) return <p style={style}>{text}</p>
  return (
    <p style={style} aria-label={text}>
      {text.split(' ').map((word, i) => (
        <motion.span
          key={`${word}-${i}`}
          aria-hidden="true"
          style={{ display: 'inline-block', marginRight: '0.28em' }}
          initial={{ opacity: 0, y: 6, filter: 'blur(4px)' }}
          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
          transition={{ delay: WORD_START + i * WORD_STEP, duration: 0.35 }}
        >
          {word}
        </motion.span>
      ))}
    </p>
  )
}

export default function Splash({ onDone }) {
  const { lang } = useLang()
  // One quote per loading screen (picked once, so it doesn't change while visible).
  const [quote] = useState(() => pickSplashQuote(lang))

  return (
    <motion.div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 'var(--z-splash)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 'var(--space-6)',
        padding: '0 var(--page-pad-x)',
        background: 'var(--gradient-hero)',
      }}
      initial={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onAnimationComplete={onDone}
    >
      <SplashLogo />
      <Quote text={quote} />
    </motion.div>
  )
}
