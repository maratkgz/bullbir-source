import { describe, expect, it } from 'vitest'
import {
  buildCalendar, calendarEvents, escapeText, FEED_MAX_ITEMS, foldLine, formatUtc, reminderEvents, selectFeedEvents,
  taskEvents, type FeedEvent,
} from '../../server/push/ics.js'
import { tokenFromUrl, feedLinks } from '../../server/routes/calendar.js'

const NOW = Date.parse('2026-12-03T10:00:00Z')
const TZ = 'Asia/Bishkek'

describe('escaping and folding', () => {
  it('escapes TEXT special characters and drops control chars', () => {
    expect(escapeText('a,b;c\\d\ne\r\nf\u0007')).toBe('a\\,b\\;c\\\\d\\ne\\nf')
  })

  it('leaves short lines alone', () => {
    expect(foldLine('SUMMARY:hi')).toBe('SUMMARY:hi')
  })

  it('folds at 75 octets with a leading space on continuations', () => {
    const line = `SUMMARY:${'x'.repeat(200)}`
    const parts = foldLine(line).split('\r\n')
    expect(parts.length).toBeGreaterThan(2)
    expect(Buffer.byteLength(parts[0] ?? '')).toBe(75)
    for (const p of parts.slice(1)) {
      expect(p.startsWith(' ')).toBe(true)
      expect(Buffer.byteLength(p)).toBeLessThanOrEqual(75)
    }
    expect(parts.map((p, i) => (i ? p.slice(1) : p)).join('')).toBe(line)
  })

  it('never splits a multi-byte character', () => {
    const line = `SUMMARY:${'привет✓😀'.repeat(20)}`
    const parts = foldLine(line).split('\r\n')
    for (const p of parts) {
      expect(Buffer.byteLength(p)).toBeLessThanOrEqual(75)
      expect(p).not.toContain('�')
    }
    expect(parts.map((p, i) => (i ? p.slice(1) : p)).join('')).toBe(line)
  })
})

describe('buildCalendar', () => {
  const events: FeedEvent[] = [
    { uid: 'task-1@bullbir.com', kind: 'allDay', date: '2026-12-05', summary: 'Ship, it; now' },
    { uid: 'reminder-2@bullbir.com', kind: 'timed', start: Date.parse('2026-12-04T03:30:00Z'), minutes: 15, summary: 'Call', alarm: true },
  ]
  const ics = buildCalendar(events, NOW)

  it('uses CRLF everywhere and the calendar headers', () => {
    expect(ics.endsWith('\r\n')).toBe(true)
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/)
    const lines = ics.split('\r\n')
    expect(lines[0]).toBe('BEGIN:VCALENDAR')
    expect(lines).toContain('X-WR-CALNAME:BullBir')
    expect(lines).toContain('REFRESH-INTERVAL;VALUE=DURATION:PT30M')
    expect(lines).toContain('X-PUBLISHED-TTL:PT30M')
    expect(lines.at(-2)).toBe('END:VCALENDAR')
  })

  it('writes all-day and timed events with escaping and an alarm', () => {
    expect(ics).toContain('DTSTART;VALUE=DATE:20261205\r\nDTEND;VALUE=DATE:20261206')
    expect(ics).toContain('SUMMARY:Ship\\, it\\; now')
    expect(ics).toContain('DTSTART:20261204T033000Z\r\nDTEND:20261204T034500Z')
    expect(ics).toContain('BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:Call\r\nTRIGGER:PT0M\r\nEND:VALARM')
    expect(ics).toContain(`DTSTAMP:${formatUtc(NOW)}`)
    expect(formatUtc(NOW)).toBe('20261203T100000Z')
  })
})

describe('mapping user documents', () => {
  it('tasks: all-day on the deadline, ✓ when done, skipped and undated left out', () => {
    const out = taskEvents([
      { id: 't1', title: 'Report', deadline: '2026-12-05', status: 'todo' },
      { id: 't2', title: 'Done one', deadline: { toMillis: () => Date.parse('2026-12-04T20:00:00Z') }, status: 'done' },
      { id: 't3', title: 'Skipped', deadline: '2026-12-05', status: 'skipped' },
      { id: 't4', title: 'No date', deadline: null, status: 'todo' },
    ], TZ)
    expect(out).toEqual([
      { uid: 'task-t1@bullbir.com', kind: 'allDay', date: '2026-12-05', summary: 'Report' },
      { uid: 'task-t2@bullbir.com', kind: 'allDay', date: '2026-12-05', summary: '✓ Done one' },
    ])
  })

  it('reminders: 15-minute timed event in the user zone with an alarm; all-day without a time', () => {
    const out = reminderEvents([
      { id: 'r1', title: 'Pills', date: '2026-12-04', time: '09:30', done: false },
      { id: 'r2', title: 'Someday', date: '2026-12-04', time: '', done: false },
      { id: 'r3', title: 'Old', date: '2026-12-04', time: '10:00', done: true },
    ], TZ)
    expect(out[0]).toEqual({ uid: 'reminder-r1@bullbir.com', kind: 'timed', start: Date.parse('2026-12-04T03:30:00Z'), minutes: 15, summary: 'Pills', alarm: true })
    expect(out[1]).toEqual({ uid: 'reminder-r2@bullbir.com', kind: 'allDay', date: '2026-12-04', summary: 'Someday' })
    expect(out[2]).toMatchObject({ summary: '✓ Old', alarm: false })
  })

  it('events: timed unless allDay; stable UIDs', () => {
    const out = calendarEvents([
      { id: 'e1', title: 'Meeting', date: '2026-12-04', time: '14:00', allDay: false },
      { id: 'e2', title: 'Holiday', date: '2026-12-31', time: '', allDay: true },
    ], 'Europe/Berlin')
    expect(out[0]).toMatchObject({ uid: 'event-e1@bullbir.com', kind: 'timed', start: Date.parse('2026-12-04T13:00:00Z'), minutes: 60 })
    expect(out[1]).toEqual({ uid: 'event-e2@bullbir.com', kind: 'allDay', date: '2026-12-31', summary: 'Holiday' })
  })

  it('keeps only the window (−30 / +365 days), sorted, capped', () => {
    const mk = (date: string, id: string): FeedEvent => ({ uid: id, kind: 'allDay', date, summary: id })
    const out = selectFeedEvents([mk('2026-12-10', 'b'), mk('2026-10-01', 'old'), mk('2026-11-10', 'a'), mk('2028-01-01', 'far')], NOW, TZ)
    expect(out.map((e) => e.uid)).toEqual(['a', 'b'])
    const many = Array.from({ length: FEED_MAX_ITEMS + 50 }, (_, i) => mk('2026-12-10', `x${i}`))
    expect(selectFeedEvents(many, NOW, TZ)).toHaveLength(FEED_MAX_ITEMS)
  })
})

describe('feed links and token parsing', () => {
  const token = 'A'.repeat(43)

  it('builds https and webcal links', () => {
    expect(feedLinks('https://bullbir.com', token)).toEqual({
      url: `https://bullbir.com/api/auth/calendar/feed?token=${token}`,
      webcal: `webcal://bullbir.com/api/auth/calendar/feed?token=${token}`,
    })
  })

  it('reads the token from direct and Vercel-rewritten URLs; rejects malformed ones', () => {
    expect(tokenFromUrl(`/api/auth/calendar/feed?token=${token}`)).toBe(token)
    expect(tokenFromUrl(`/api/auth-router?__path=calendar/feed&token=${token}`)).toBe(token)
    expect(tokenFromUrl('/api/auth/calendar/feed?token=short')).toBeNull()
    expect(tokenFromUrl('/api/auth/calendar/feed')).toBeNull()
  })
})
