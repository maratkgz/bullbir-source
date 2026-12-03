import { describe, expect, it } from 'vitest'
import { addDays, dateKeyInTz, isDateKey, isTimeHM, isValidTimeZone, toDateKey, weekdayOf, zonedParts, zonedToUtc } from '../../server/push/time.js'

describe('time-zone helpers', () => {
  it('validates IANA zones via Intl', () => {
    expect(isValidTimeZone('Asia/Bishkek')).toBe(true)
    expect(isValidTimeZone('Europe/Berlin')).toBe(true)
    expect(isValidTimeZone('UTC')).toBe(true)
    expect(isValidTimeZone('Mars/Olympus')).toBe(false)
    expect(isValidTimeZone('')).toBe(false)
  })

  it('validates date keys and HH:MM', () => {
    expect(isDateKey('2026-12-03')).toBe(true)
    expect(isDateKey('2026-02-30')).toBe(false)
    expect(isDateKey('2026-1-3')).toBe(false)
    expect(isTimeHM('08:00')).toBe(true)
    expect(isTimeHM('23:59')).toBe(true)
    expect(isTimeHM('24:00')).toBe(false)
    expect(isTimeHM('8:00')).toBe(false)
  })

  it('converts wall time in Asia/Bishkek (UTC+6, no DST)', () => {
    expect(new Date(zonedToUtc('2026-12-03', '08:00', 'Asia/Bishkek')).toISOString()).toBe('2026-12-03T02:00:00.000Z')
    expect(new Date(zonedToUtc('2026-07-01', '00:30', 'Asia/Bishkek')).toISOString()).toBe('2026-06-30T18:30:00.000Z')
  })

  it('converts wall time in Europe/Berlin on both sides of DST', () => {
    expect(new Date(zonedToUtc('2026-01-15', '09:00', 'Europe/Berlin')).toISOString()).toBe('2026-01-15T08:00:00.000Z')
    expect(new Date(zonedToUtc('2026-07-15', '09:00', 'Europe/Berlin')).toISOString()).toBe('2026-07-15T07:00:00.000Z')
  })

  it('moves a time inside the spring-forward gap past the gap', () => {
    // 2026-03-29 02:30 does not exist in Berlin (02:00 → 03:00).
    const t = zonedToUtc('2026-03-29', '02:30', 'Europe/Berlin')
    expect(new Date(t).toISOString()).toBe('2026-03-29T01:30:00.000Z') // 03:30 CEST
  })

  it('takes the first occurrence of a repeated autumn time', () => {
    // 2026-10-25 02:30 happens twice in Berlin; the first is CEST (UTC+2).
    expect(new Date(zonedToUtc('2026-10-25', '02:30', 'Europe/Berlin')).toISOString()).toBe('2026-10-25T00:30:00.000Z')
  })

  it('reads instants back as local dates and parts', () => {
    const ms = Date.parse('2026-12-03T20:00:00Z')
    expect(dateKeyInTz(ms, 'Asia/Bishkek')).toBe('2026-12-04')
    expect(dateKeyInTz(ms, 'Europe/Berlin')).toBe('2026-12-03')
    expect(zonedParts(ms, 'Asia/Bishkek')).toMatchObject({ hour: 2, minute: 0, weekday: 5 })
  })

  it('does calendar arithmetic on date keys', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2024-03-01', -1)).toBe('2024-02-29')
    expect(weekdayOf('2026-12-06')).toBe(0) // Sunday
  })

  it('normalises stored date values', () => {
    expect(toDateKey('2026-12-03', 'UTC')).toBe('2026-12-03')
    expect(toDateKey({ toMillis: () => Date.parse('2026-12-03T19:00:00Z') }, 'Asia/Bishkek')).toBe('2026-12-04')
    expect(toDateKey(new Date('2026-12-03T10:00:00Z'), 'UTC')).toBe('2026-12-03')
    expect(toDateKey('', 'UTC')).toBeNull()
    expect(toDateKey(null, 'UTC')).toBeNull()
    expect(toDateKey('garbage', 'UTC')).toBeNull()
  })
})
