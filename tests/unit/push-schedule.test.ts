import { describe, expect, it } from 'vitest'
import { clip, eveningMessage, morningMessage, ruPlural, testMessage, toLang } from '../../server/push/messages.js'
import {
  defaultPrefs, dueReminders, dueSlots, eveningDue, morningDue, reminderKey, sentMarkerId, slotDatesInWindow,
  weeklyDue, windowEndingAt, type NotifyPrefs,
} from '../../server/push/schedule.js'

const BISHKEK = 'Asia/Bishkek'
const at = (iso: string) => Date.parse(iso)
const prefs = (over: Partial<NotifyPrefs> = {}): NotifyPrefs => ({ ...defaultPrefs(BISHKEK), ...over })

describe('dispatch window', () => {
  it('fires a slot exactly once across consecutive 5-minute runs', () => {
    // 08:00 Bishkek = 02:00Z. Runs at 01:55Z, 02:00Z, 02:05Z.
    const runs = ['2026-12-03T01:55:00Z', '2026-12-03T02:00:00Z', '2026-12-03T02:05:00Z']
    const hits = runs.map((r) => slotDatesInWindow('08:00', BISHKEK, windowEndingAt(at(r))))
    expect(hits).toEqual([[], ['2026-12-03'], []])
  })

  it('handles a window straddling local midnight', () => {
    // 00:00 Bishkek on Dec 4 = 18:00Z Dec 3.
    expect(slotDatesInWindow('00:00', BISHKEK, windowEndingAt(at('2026-12-03T18:02:00Z')))).toEqual(['2026-12-04'])
    expect(slotDatesInWindow('23:58', BISHKEK, windowEndingAt(at('2026-12-03T18:01:00Z')))).toEqual(['2026-12-03'])
  })

  it('uses the user zone, including DST', () => {
    // 08:00 Berlin in summer = 06:00Z.
    expect(slotDatesInWindow('08:00', 'Europe/Berlin', windowEndingAt(at('2026-07-01T06:03:00Z')))).toEqual(['2026-07-01'])
    expect(slotDatesInWindow('08:00', 'Europe/Berlin', windowEndingAt(at('2026-07-01T07:03:00Z')))).toEqual([])
  })
})

describe('reminders', () => {
  const w = windowEndingAt(at('2026-12-03T03:32:00Z')) // 09:27–09:32 Bishkek
  const base = { title: 'Call mom', date: '2026-12-03', done: false }

  it('selects open reminders whose time is in the window', () => {
    const due = dueReminders(prefs(), [
      { id: 'a', ...base, time: '09:30' },
      { id: 'b', ...base, time: '09:30', done: true },
      { id: 'c', ...base, time: '09:40' },
      { id: 'd', ...base, time: '' },
      { id: 'e', ...base, time: '09:30', date: '2026-12-04' },
    ], w, 'ru')
    expect(due.map((d) => d.key)).toEqual(['rem:a:2026-12-03:0930'])
    expect(due[0]?.payload).toEqual({ title: 'Напоминание', body: 'Call mom', url: '/app/reminders', tag: 'rem-a' })
  })

  it('sends nothing when reminders are switched off', () => {
    expect(dueReminders(prefs({ reminders: false }), [{ id: 'a', ...base, time: '09:30' }], w, 'ru')).toEqual([])
  })

  it('builds stable dedupe keys and marker ids', () => {
    expect(reminderKey('r1', '2026-12-03', '09:30')).toBe('rem:r1:2026-12-03:0930')
    expect(sentMarkerId('uid1', 'morning:2026-12-03')).toBe('uid1_morning:2026-12-03')
    expect(sentMarkerId('u', 'a/b')).not.toContain('/')
  })
})

describe('daily slots', () => {
  it('reports morning/evening/weekly when their times fall in the window', () => {
    expect(dueSlots(prefs(), windowEndingAt(at('2026-12-03T02:00:00Z')))).toEqual({ morning: '2026-12-03' })
    expect(dueSlots(prefs(), windowEndingAt(at('2026-12-03T15:00:00Z')))).toEqual({ evening: '2026-12-03' })
    // 2026-12-06 is a Sunday; 19:00 Bishkek = 13:00Z.
    expect(dueSlots(prefs(), windowEndingAt(at('2026-12-06T13:00:00Z')))).toEqual({ weekly: '2026-12-06' })
    // Same time on a Saturday: no weekly.
    expect(dueSlots(prefs(), windowEndingAt(at('2026-12-05T13:00:00Z')))).toEqual({})
  })

  it('respects switched-off slots and custom times', () => {
    const p = prefs({ morning: { on: false, time: '08:00' }, evening: { on: true, time: '20:15' } })
    expect(dueSlots(p, windowEndingAt(at('2026-12-03T02:00:00Z')))).toEqual({})
    expect(dueSlots(p, windowEndingAt(at('2026-12-03T14:15:00Z')))).toEqual({ evening: '2026-12-03' })
  })

  it('morning lists today\'s open tasks (first three titles), else a nudge', () => {
    const tasks = [
      { title: 'A', deadlineKey: '2026-12-03', status: 'todo' },
      { title: 'B', deadlineKey: '2026-12-03', status: 'todo' },
      { title: 'C', deadlineKey: '2026-12-03', status: 'todo' },
      { title: 'D', deadlineKey: '2026-12-03', status: 'todo' },
      { title: 'done', deadlineKey: '2026-12-03', status: 'done' },
      { title: 'skip', deadlineKey: '2026-12-03', status: 'skipped' },
      { title: 'tomorrow', deadlineKey: '2026-12-04', status: 'todo' },
    ]
    const due = morningDue('2026-12-03', tasks, 'ru')
    expect(due.key).toBe('morning:2026-12-03')
    expect(due.payload.body).toBe('4 задачи на сегодня: A, B, C')
    expect(due.payload.url).toBe('/app/dashboard')
    expect(morningDue('2026-12-03', [], 'en').payload.body).toMatch(/No tasks for today/)
  })

  it('evening only when a habit is still open today', () => {
    const habits = [{ completions: ['2026-12-03'] }, { completions: [] }, { completions: undefined }]
    const due = eveningDue('2026-12-03', habits, 'ru')
    expect(due?.payload).toEqual({ title: 'Привычки', body: 'Отметь привычки: 2 осталось', url: '/app/habits', tag: 'evening' })
    expect(eveningDue('2026-12-03', [{ completions: ['2026-12-03'] }], 'ru')).toBeNull()
    expect(eveningDue('2026-12-03', [], 'ru')).toBeNull()
  })

  it('weekly points to the review', () => {
    expect(weeklyDue('2026-12-06', 'kg')).toEqual({ key: 'weekly:2026-12-06', payload: { title: 'Аптанын жыйынтыгы', body: 'Аптанын сереги даяр', url: '/app/review', tag: 'weekly' } })
  })
})

describe('messages', () => {
  it('uses Russian plural forms', () => {
    expect([1, 2, 5, 11, 21, 22, 25].map((n) => ruPlural(n, 'задача', 'задачи', 'задач')))
      .toEqual(['задача', 'задачи', 'задач', 'задач', 'задача', 'задачи', 'задач'])
  })

  it('falls back to Russian and has real Kyrgyz letters', () => {
    expect(toLang('de')).toBe('ru')
    expect(testMessage('ru').body).toBe('BullBir: уведомления работают')
    expect(morningMessage('kg', ['X']).body).toBe('Бүгүнкү 1 тапшырма: X')
    expect(testMessage('kg').body).toBe('BullBir: билдирмелер иштеп жатат')
    expect(eveningMessage('kg', 2).body).toBe('Адаттарыңды белгиле: 2 калды')
    expect(morningMessage('en', ['X']).body).toBe('1 task for today: X')
  })

  it('clips long text on code points', () => {
    expect(clip('😀'.repeat(10), 5)).toBe('😀😀😀😀…')
    expect(clip('  a \n b  ', 10)).toBe('a b')
  })
})
