import { describe, expect, it } from 'vitest'
import { dayClock } from './sessionStatus'
import { snoozeTimes } from './snooze'

describe('snoozeTimes', () => {
  const offered = (now: Date): string[][] =>
    snoozeTimes(now).map(({ label, at }) => [label, dayClock(at, now)])

  it('offers two hours from now, tomorrow morning, and Monday morning', () => {
    expect(offered(new Date(2027, 0, 1, 14))).toEqual([
      ['In 1 hour', '15:00'],
      ['In 3 hours', '17:00'],
      ['Tomorrow morning', 'Sat 09:00'],
      ['Monday morning', 'Mon 09:00']
    ])
  })

  it('offers this morning before 09:00', () => {
    expect(offered(new Date(2027, 0, 2, 0, 30))).toEqual([
      ['In 1 hour', '01:30'],
      ['In 3 hours', '03:30'],
      ['This morning', '09:00'],
      ['Monday morning', 'Mon 09:00']
    ])
  })

  it('offers Monday once when tomorrow is Monday', () => {
    expect(offered(new Date(2027, 0, 3, 14))).toEqual([
      ['In 1 hour', '15:00'],
      ['In 3 hours', '17:00'],
      ['Tomorrow morning', 'Mon 09:00']
    ])
  })

  it('offers the next Monday on a Monday', () => {
    expect(snoozeTimes(new Date(2027, 0, 4, 14)).at(-1)).toEqual({
      label: 'Monday morning',
      at: new Date(2027, 0, 11, 9)
    })
  })
})
