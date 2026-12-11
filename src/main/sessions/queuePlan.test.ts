import { describe, expect, it } from 'vitest'
import type { Ticket } from '../../shared/types'
import { addedCycle, parseQueuePlan, QUEUE_SCHEMA, queuePrompt } from './queuePlan'

const ticket = (number: number, over: Partial<Ticket> = {}): Ticket => ({
  key: `octo/shop#${number}`,
  itemId: `item-${number}`,
  number,
  title: `Ticket ${number}`,
  body: `Body of ${number}.`,
  url: `https://github.com/octo/shop/issues/${number}`,
  repo: 'octo/shop',
  status: 'Todo',
  doneAt: null,
  labels: [{ name: 'autopilot', color: '' }],
  assignees: [],
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-02T00:00:00.000Z',
  parent: null,
  subIssues: { completed: 0, total: 0, items: [] },
  boardFields: [],
  blockedBy: [],
  mergedPr: null,
  mergedAt: null,
  prStage: null,
  ...over
})
const ref = (t: Ticket): Ticket['blockedBy'][number] => ({
  key: t.key,
  number: t.number,
  title: t.title,
  repo: t.repo
})
const api = { name: 'area: api', description: 'The orders API' }
const web = { name: 'area: web', description: 'The storefront' }
const answer = (structured: unknown): string =>
  JSON.stringify({ type: 'result', is_error: false, structured_output: structured })
const plan = (
  tickets: { number: number; area: string; blockedBy: number[] }[],
  over: Record<string, unknown> = {}
): string => answer({ tickets, newAreas: [], reason: 'r', ...over })
const open = (ts: Ticket[]): { key: string; number: number; title: string }[] =>
  ts.map(({ key, number, title }) => ({ key, number, title }))

describe('parseQueuePlan', () => {
  it('orders the tickets by their links, then in start order, and marks what Apply adds', () => {
    const t38 = ticket(38)
    const t41 = ticket(41, { createdAt: '2026-09-01T00:00:00.000Z' })
    const t43 = ticket(43, { labels: [{ name: 'area: api', color: '' }], priority: 1 })
    const t44 = ticket(44, { blockedBy: [ref(t38)] })
    const set = [t44, t41, t38, t43]
    const result = parseQueuePlan(
      plan([
        { number: 44, area: 'area: api', blockedBy: [38, 43] },
        { number: 41, area: 'area: web', blockedBy: [38] },
        { number: 38, area: 'area: api', blockedBy: [] },
        { number: 43, area: 'area: web', blockedBy: [] }
      ]),
      { set, all: set, areas: [api, web], open: open(set), service: 'GitHub' }
    )
    expect(result.tickets.map((t) => t.number)).toEqual([43, 38, 41, 44])
    expect(result.tickets.find((t) => t.number === 44)).toEqual({
      key: 'octo/shop#44',
      number: 44,
      title: 'Ticket 44',
      area: 'area: api',
      addArea: true,
      after: [
        { key: 'octo/shop#38', number: 38, title: 'Ticket 38', added: false },
        { key: 'octo/shop#43', number: 43, title: 'Ticket 43', added: true }
      ]
    })
    expect(result.tickets.find((t) => t.number === 43)).toMatchObject({
      area: 'area: api',
      addArea: false
    })
  })

  it('refuses a cycle among the proposed and existing links', () => {
    const t1 = ticket(1, { blockedBy: [ref(ticket(2))] })
    const t2 = ticket(2)
    expect(() =>
      parseQueuePlan(
        plan([
          { number: 1, area: 'area: api', blockedBy: [] },
          { number: 2, area: 'area: api', blockedBy: [1] }
        ]),
        { set: [t1, t2], all: [t1, t2], areas: [api], open: open([t1, t2]), service: 'GitHub' }
      )
    ).toThrow('Claude proposed links that form a cycle: #2 → #1 → #2')
  })

  it('plans around a cycle the board already has', () => {
    const t1 = ticket(1, { blockedBy: [ref(ticket(2))] })
    const t2 = ticket(2, { blockedBy: [ref(ticket(1))] })
    const t3 = ticket(3)
    const result = parseQueuePlan(
      plan([
        { number: 1, area: 'area: api', blockedBy: [] },
        { number: 2, area: 'area: api', blockedBy: [] },
        { number: 3, area: 'area: api', blockedBy: [1] }
      ]),
      {
        set: [t1, t2, t3],
        all: [t1, t2, t3],
        areas: [api],
        open: open([t1, t2, t3]),
        service: 'GitHub'
      }
    )
    expect(result.tickets.map((t) => t.number)).toEqual([2, 1, 3])
  })

  it('drops a blocker that is not an open ticket and a ticket blocking itself', () => {
    const t1 = ticket(1)
    const result = parseQueuePlan(plan([{ number: 1, area: 'area: api', blockedBy: [1, 99] }]), {
      set: [t1],
      all: [t1],
      areas: [api],
      open: open([t1]),
      service: 'GitHub'
    })
    expect(result.tickets[0].after).toEqual([])
  })

  it('refuses an answer that leaves out a ticket without an area, or picks an unknown area', () => {
    const t1 = ticket(1)
    const t2 = ticket(2)
    const ctx = {
      set: [t1, t2],
      all: [t1, t2],
      areas: [api],
      open: open([t1, t2]),
      service: 'GitHub' as const
    }
    expect(() =>
      parseQueuePlan(plan([{ number: 1, area: 'area: api', blockedBy: [] }]), ctx)
    ).toThrow('Claude left out #2')
    expect(() =>
      parseQueuePlan(
        plan([
          { number: 1, area: 'area: api', blockedBy: [] },
          { number: 2, area: 'area: x', blockedBy: [] }
        ]),
        ctx
      )
    ).toThrow(`Claude picked "area: x" for #2, which isn't one of the area labels`)
  })

  it('takes new areas only when the repo has none, and checks them', () => {
    const t1 = ticket(1)
    const ctx = { set: [t1], all: [t1], areas: [], open: open([t1]), service: 'GitHub' as const }
    const fresh = { name: 'area: web', description: 'The storefront' }
    expect(
      parseQueuePlan(
        plan([{ number: 1, area: 'area: web', blockedBy: [] }], { newAreas: [fresh] }),
        ctx
      ).newAreas
    ).toEqual([fresh])
    expect(() =>
      parseQueuePlan(
        plan([{ number: 1, area: 'web', blockedBy: [] }], {
          newAreas: [{ name: 'web', description: 'x' }]
        }),
        ctx
      )
    ).toThrow("Claude proposed an area label Sandtable can't use")
  })
})

describe('addedCycle', () => {
  it('finds a cycle an added link closes, and ignores one the board already has', () => {
    const links = new Map([
      ['a', ['b']],
      ['b', ['c']],
      ['c', []],
      ['x', ['y']],
      ['y', ['x']]
    ])
    expect(addedCycle(links, new Map([['a', ['b']]]))).toBeUndefined()
    const closed = new Map([...links, ['c', ['a']]])
    expect(addedCycle(closed, new Map([['c', ['a']]]))).toEqual(['c', 'a', 'b', 'c'])
  })
})

describe('queuePrompt', () => {
  it('lists each ticket with its area and existing blockers, and asks only for missing links', () => {
    const t38 = ticket(38)
    const t44 = ticket(44, { blockedBy: [ref(t38)], labels: [{ name: 'area: api', color: '' }] })
    const prompt = queuePrompt([t38, t44], [api], open([t38, t44]), 'GitHub')
    expect(prompt).toContain('- area: api: The orders API')
    expect(prompt).toContain('GitHub issue octo/shop#44: Ticket 44')
    expect(prompt).toContain('Area: area: api')
    expect(prompt).toContain('Already blocked by: #38')
    expect(prompt).toContain('list only blockers it does not already have')
    expect(QUEUE_SCHEMA.required).toEqual(['tickets', 'newAreas', 'reason'])
  })

  it('shows open blockers of other issues, and names Jira areas and keys as triage does', () => {
    const t1 = ticket(1, { key: 'INF-1' })
    const t5 = ticket(5, { key: 'INF-5', blockedBy: [{ ...ref(t1), key: 'INF-1' }] })
    const prompt = queuePrompt(
      [t1],
      [],
      open([t1, t5]).map((i, n) => ({ ...i, blockedBy: n ? t5.blockedBy : [] })),
      'Jira'
    )
    expect(prompt).toContain('- INF-5 Ticket 5 (blocked by INF-1)')
    expect(prompt).toContain('"area:<name>" with no spaces')
    expect(prompt).toContain('such as 12 for INF-12')
  })
})
