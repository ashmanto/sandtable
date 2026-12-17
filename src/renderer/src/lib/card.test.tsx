import { describe, expect, it } from 'vitest'
import { stateWords } from './card'

describe('stateWords', () => {
  const now = new Date('2026-10-24T12:34:30.000Z')
  const stall = (since: string): { since: string; reason: string } => ({ since, reason: 'x' })

  it('says how long a session has stalled, in minutes and then in hours', () => {
    expect(stateWords('stalled', undefined, stall('2026-10-24T12:00:00.000Z'), now)).toBe(
      'Stalled · 35m'
    )
    expect(stateWords('stalled', undefined, stall('2026-10-24T10:29:00.000Z'), now)).toBe(
      'Stalled · 2h'
    )
    expect(stateWords('stalled')).toBe('Stalled')
  })
})
