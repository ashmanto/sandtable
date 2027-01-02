import { describe, expect, it } from 'vitest'
import { stateWords } from './card'

describe('stateWords', () => {
  const now = new Date('2026-10-24T12:34:30.000Z')
  const stall = (since: string): { since: string; reason: string } => ({ since, reason: 'x' })

  it('says how long a session has stalled, in minutes and then in hours', () => {
    expect(stateWords('stalled', { stall: stall('2026-10-24T12:00:00.000Z') }, now)).toBe(
      'Stalled · 35m'
    )
    expect(stateWords('stalled', { stall: stall('2026-10-24T10:29:00.000Z') }, now)).toBe(
      'Stalled · 2h'
    )
    expect(stateWords('stalled')).toBe('Stalled')
  })

  it('says when a snooze ends', () => {
    const at = new Date(2027, 0, 1, 14)
    const until = (d: Date): string =>
      stateWords('snoozed', { snooze: { until: d.toISOString(), state: 'needsYou' } }, at)
    expect(until(new Date(2027, 0, 1, 16, 10))).toBe('Snoozed · Until 16:10')
    expect(until(new Date(2027, 0, 2, 9))).toBe('Snoozed · Until Sat 09:00')
    expect(stateWords('snoozed')).toBe('Snoozed')
  })
})
