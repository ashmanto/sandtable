import { describe, expect, it, vi, type Mock } from 'vitest'
import type { Project, SessionRecord, StartFailure, Ticket } from '../shared/types'
import { statusMapOf } from '../shared/columns'
import { folderError } from '../shared/repo'
import { AUTOPILOT } from '../shared/sessions'
import { project, session, ticket } from './test/orchestrator'
import { createAutopilot } from './autopilot'

const on: Project = { ...project, autopilot: true }
const labeled = (n: number, over: Partial<Ticket> = {}): Ticket =>
  ticket({
    key: `octo/shop#${n}`,
    number: n,
    title: `Ticket ${n}`,
    labels: [
      { name: 'Autopilot', color: 'fff' },
      { name: 'area: shop', color: 'fff' }
    ],
    ...over
  })

type Ctx = Parameters<typeof createAutopilot>[0]
type Fakes = {
  [K in 'checkStart' | 'checkReady' | 'overlap' | 'start']: Mock<Ctx[K]>
}

const make = (
  tickets: Ticket[],
  opts: {
    project?: Project
    sessions?: SessionRecord[]
    failures?: StartFailure[]
    fakes?: Partial<Fakes>
    starting?: string[]
    over?: Partial<Ctx>
  } = {}
): {
  pilot: ReturnType<typeof createAutopilot>
  projects: Project[]
  fakes: Fakes
  failures: () => StartFailure[]
  sessions: SessionRecord[]
  synced: Ctx['synced']
} => {
  const sessions = opts.sessions ?? []
  let failures = opts.failures ?? []
  const projects = [opts.project ?? on]
  const fakes: Fakes = {
    checkStart: vi.fn<Ctx['checkStart']>(async () => ({
      triage: false,
      problems: [],
      overlap: [],
      ready: false
    })),
    checkReady: vi.fn<Ctx['checkReady']>(async () => []),
    overlap: vi.fn<Ctx['overlap']>(async () => []),
    start: vi.fn<Ctx['start']>(async (_p, key) => {
      sessions.push(session({ id: key, ticketKey: key }))
    }),
    ...opts.fakes
  }
  const synced: Ctx['synced'] = new Map([['p1', { tickets, syncedAt: '2026-12-11T09:59:00.000Z' }]])
  const pilot = createAutopilot({
    now: () => new Date('2026-12-11T10:00:00.000Z'),
    stopped: () => false,
    paused: () => false,
    projects: () => projects,
    sessions: () => sessions,
    synced,
    statusMapOf,
    busyKeys: () => ({ starting: opts.starting ?? [], checking: [] }),
    startFailures: () => failures,
    setStartFailures: (next) => (failures = next),
    persist: async () => undefined,
    changed: () => undefined,
    eventsSize: async () => 0,
    prompted: async () => false,
    busy: async () => false,
    cleanUp: async () => ({ removed: true }),
    ...fakes,
    ...opts.over
  })
  return { pilot, projects, fakes, failures: () => failures, sessions, synced }
}

const started = (fakes: Fakes): string[] => fakes.start.mock.calls.map((c) => c[1])

describe('Autopilot', () => {
  it('starts labeled To do tickets up to the limit', async () => {
    const t = make([
      labeled(1),
      ticket({ key: 'octo/shop#2', number: 2 }),
      labeled(3, { status: 'In Progress' }),
      labeled(4),
      labeled(5)
    ])
    await t.pilot.run('p1')
    expect(started(t.fakes)).toEqual(['octo/shop#1', 'octo/shop#4'])
    expect(t.fakes.start).toHaveBeenCalledWith('p1', 'octo/shop#1', 'octo/shop')
  })

  it('starts by priority, then oldest first, with unprioritized tickets last', async () => {
    const t = make(
      [
        labeled(1, { createdAt: '2026-10-01T00:00:00Z' }),
        labeled(2, { priority: 2, createdAt: '2026-10-02T00:00:00Z' }),
        labeled(3, { priority: 1, createdAt: '2026-10-05T00:00:00Z' }),
        labeled(4, { priority: 1, createdAt: '2026-10-03T00:00:00Z' }),
        labeled(5, { createdAt: '2026-09-01T00:00:00Z' })
      ],
      { project: { ...on, wipLimit: 5 } }
    )
    await t.pilot.run('p1')
    expect(started(t.fakes)).toEqual([4, 3, 2, 5, 1].map((n) => `octo/shop#${n}`))
  })

  it('does nothing in a project without Autopilot', async () => {
    const t = make([labeled(1)], { project })
    await t.pilot.run('p1')
    expect(t.fakes.start).not.toHaveBeenCalled()
  })

  it("uses the project's label and limit", async () => {
    const t = make(
      [
        labeled(1),
        labeled(2, { labels: [{ name: 'ship-it', color: 'fff' }] }),
        labeled(3, { labels: [{ name: 'Ship-It', color: 'fff' }] })
      ],
      { project: { ...on, autopilotLabel: 'ship-it', wipLimit: 1 } }
    )
    await t.pilot.run('p1')
    expect(started(t.fakes)).toEqual(['octo/shop#2'])
  })

  it('counts a session at Needs you, but not one whose ticket is done', async () => {
    const tickets = [labeled(1), labeled(2), ticket({ key: 'octo/shop#9', status: 'Done' })]
    const waiting = session({ id: 'w', ticketKey: 'octo/shop#8', state: 'needsYou' })
    const done = session({ id: 'd', ticketKey: 'octo/shop#9', state: 'running' })
    const t = make(tickets, { sessions: [waiting, done] })
    await t.pilot.run('p1')
    expect(started(t.fakes)).toEqual(['octo/shop#1'])
  })

  it('starts the next ticket after one reaches Done', async () => {
    const tickets = [labeled(1), labeled(2), labeled(3)]
    const t = make(tickets)
    await t.pilot.run('p1')
    expect(started(t.fakes)).toEqual(['octo/shop#1', 'octo/shop#2'])
    tickets[0].status = 'Done'
    await t.pilot.run('p1')
    expect(started(t.fakes)).toEqual(['octo/shop#1', 'octo/shop#2', 'octo/shop#3'])
  })

  it('skips a ticket that has a session', async () => {
    const t = make([labeled(1), labeled(2)], {
      sessions: [session({ id: 'f', ticketKey: 'octo/shop#1', state: 'finished' })]
    })
    await t.pilot.run('p1')
    expect(started(t.fakes)).toEqual(['octo/shop#2'])
  })

  it.each<[string, Partial<Fakes>, Ticket, string]>([
    [
      'no area label',
      {
        checkStart: vi.fn<Ctx['checkStart']>(async () => ({
          triage: true,
          problems: [],
          overlap: [],
          ready: false
        }))
      },
      labeled(1, { labels: [{ name: 'autopilot', color: 'fff' }] }),
      '#1 needs an area label first'
    ],
    [
      'an open blocker',
      {
        checkStart: vi.fn<Ctx['checkStart']>(async () => ({
          triage: false,
          problems: ['Blocked by #7: Schema'],
          overlap: [],
          ready: false
        }))
      },
      labeled(1),
      'Blocked by #7: Schema'
    ],
    [
      'readiness gaps',
      {
        checkStart: vi.fn<Ctx['checkStart']>(async () => ({
          triage: false,
          problems: [],
          overlap: [],
          ready: true
        })),
        checkReady: vi.fn<Ctx['checkReady']>(async () => ['Which screen?'])
      },
      labeled(1),
      'The readiness check found gaps in #1:\nWhich screen?'
    ],
    [
      'an overlap',
      {
        overlap: vi.fn<Ctx['overlap']>(async () => [
          { key: 'octo/shop#5', number: 5, title: 'Cart', reason: 'Same file' }
        ])
      },
      labeled(1),
      '#1 overlaps work in progress:\n#5 Cart: Same file'
    ],
    [
      'an unknown repo in a project with several',
      {},
      labeled(1, { key: 'APP-1', repo: '' }),
      'Choose the repo for this ticket'
    ]
  ])('records a refusal for %s and starts nothing', async (_name, fakes, t1, reason) => {
    const t = make([t1], { fakes })
    await t.pilot.run('p1')
    expect(t.failures()).toEqual([
      {
        projectId: 'p1',
        ticketKey: t1.key,
        at: '2026-12-11T10:00:00.000Z',
        reason,
        repo: null,
        seen: expect.any(String)
      }
    ])
    expect(t.sessions).toEqual([])
  })

  it("uses the project's only repo for a ticket without one", async () => {
    const t = make([labeled(1, { key: 'APP-1', repo: '' })], {
      project: { ...on, repos: [project.repos[0]] }
    })
    await t.pilot.run('p1')
    expect(t.fakes.start).toHaveBeenCalledWith('p1', 'APP-1', 'octo/shop')
  })

  it('keeps the lines of a failed setup it records', async () => {
    const failures: StartFailure[] = []
    const t = make([labeled(1)], {
      failures,
      fakes: {
        start: vi.fn<Ctx['start']>(async () => {
          failures.push({
            projectId: 'p1',
            ticketKey: 'octo/shop#1',
            at: '2026-12-11T10:00:00.000Z',
            reason: 'Setup failed',
            repo: null,
            lines: ['npm ERR!']
          })
          throw new Error('Setup failed')
        })
      }
    })
    await t.pilot.run('p1')
    expect(t.failures()).toEqual([expect.objectContaining({ lines: ['npm ERR!'] })])
    expect(t.failures()[0].seen).toBeUndefined()
  })

  it('tries a refused ticket again only after it, its blockers, or the work it overlaps change', async () => {
    const tickets = [labeled(1)]
    let busy = ['octo/shop#5']
    const checkReady = vi.fn<Ctx['checkReady']>(async () => ['Which screen?'])
    const t = make(tickets, {
      fakes: {
        checkReady,
        checkStart: vi.fn<Ctx['checkStart']>(async () => ({
          triage: false,
          problems: [],
          overlap: busy.map((k) => ({ key: k, number: 5, title: 'Cart' })),
          ready: true
        }))
      }
    })
    await t.pilot.run('p1')
    await t.pilot.run('p1')
    expect(checkReady).toHaveBeenCalledTimes(1)
    tickets[0] = { ...tickets[0], updatedAt: '2026-12-11T09:00:00.000Z' }
    await t.pilot.run('p1')
    expect(checkReady).toHaveBeenCalledTimes(2)
    tickets[0] = {
      ...tickets[0],
      blockedBy: [{ key: 'octo/shop#7', number: 7, title: 'Schema', repo: 'octo/shop' }]
    }
    await t.pilot.run('p1')
    expect(checkReady).toHaveBeenCalledTimes(3)
    busy = []
    await t.pilot.run('p1')
    expect(checkReady).toHaveBeenCalledTimes(4)
    await t.pilot.run('p1')
    expect(checkReady).toHaveBeenCalledTimes(4)
  })

  it('stops a pass when Autopilot is turned off during it', async () => {
    const t = make([labeled(1), labeled(2)])
    t.fakes.start.mockImplementationOnce(async () => {
      t.projects[0] = project
    })
    await t.pilot.run('p1')
    expect(started(t.fakes)).toEqual(['octo/shop#1'])
  })

  it('counts a start still in setup toward the limit', async () => {
    const t = make([labeled(1), labeled(2)], { starting: ['octo/shop#9'] })
    await t.pilot.run('p1')
    expect(started(t.fakes)).toEqual(['octo/shop#1'])
  })

  it('records nothing when the ticket started by another way during its checks', async () => {
    const t = make([labeled(1)])
    t.fakes.start.mockImplementationOnce(async () => {
      t.sessions.push(session({ id: 'x', ticketKey: 'octo/shop#1' }))
      throw new Error('Ticket is already starting')
    })
    await t.pilot.run('p1')
    expect(t.failures()).toEqual([])
  })

  it('keeps the repo of a missing folder, so fixing the folder clears the refusal', async () => {
    const t = make([labeled(1)], {
      fakes: {
        overlap: vi.fn<Ctx['overlap']>(async () => {
          throw new Error(folderError('octo/shop'))
        })
      }
    })
    await t.pilot.run('p1')
    expect(t.failures()).toEqual([expect.objectContaining({ repo: 'octo/shop' })])
  })

  it('tries again a ticket whose Start failed by a click', async () => {
    const t = make([labeled(1)], {
      failures: [
        {
          projectId: 'p1',
          ticketKey: 'octo/shop#1',
          at: '2026-12-10T10:00:00.000Z',
          reason: 'Setup failed',
          repo: null
        }
      ]
    })
    await t.pilot.run('p1')
    expect(started(t.fakes)).toEqual(['octo/shop#1'])
  })

  it('runs one pass at a time per project', async () => {
    let release = (): void => undefined
    const t = make([labeled(1), labeled(2)], {
      fakes: {
        checkStart: vi.fn<Ctx['checkStart']>(
          () =>
            new Promise((resolve) => {
              release = () => resolve({ triage: false, problems: [], overlap: [], ready: false })
            })
        )
      }
    })
    const first = t.pilot.run('p1')
    await t.pilot.run('p1')
    release()
    await vi.waitFor(() => expect(t.fakes.checkStart).toHaveBeenCalledTimes(2))
    release()
    await first
    expect(started(t.fakes)).toEqual(['octo/shop#1', 'octo/shop#2'])
  })

  it.each<[string, (t: ReturnType<typeof make>, tickets: Ticket[]) => void]>([
    ['Autopilot was turned off', (t) => (t.projects[0] = project)],
    [
      'a live session filled the limit',
      (t) =>
        t.sessions.push(
          session({ id: 'a', ticketKey: 'octo/shop#8' }),
          session({ id: 'b', ticketKey: 'octo/shop#9' })
        )
    ],
    ['the ticket left To do', (_t, tickets) => (tickets[0].status = 'In Progress')]
  ])('starts and records nothing when %s during the checks', async (_name, change) => {
    const tickets = [labeled(1)]
    const t = make(tickets, {
      fakes: {
        checkStart: vi.fn<Ctx['checkStart']>(async () => ({
          triage: false,
          problems: [],
          overlap: [],
          ready: true
        })),
        checkReady: vi.fn<Ctx['checkReady']>(async () => {
          change(t, tickets)
          return []
        })
      }
    })
    await t.pilot.run('p1')
    expect(t.fakes.start).not.toHaveBeenCalled()
    expect(t.failures()).toEqual([])
  })

  it("counts a finished Autopilot session whose ticket isn't done and whose worktree is kept", async () => {
    const tickets = [
      labeled(1),
      labeled(2),
      labeled(3),
      ticket({ key: 'octo/shop#6', number: 6, status: 'Done' }),
      ticket({ key: 'octo/shop#7', number: 7, status: 'In Progress' }),
      ticket({ key: 'octo/shop#8', number: 8, status: 'In Progress' })
    ]
    const finished = (
      id: string,
      ticketKey: string,
      over: Partial<SessionRecord> = {}
    ): SessionRecord => session({ id, ticketKey, state: 'finished', startedBy: AUTOPILOT, ...over })
    const t = make(tickets, {
      project: { ...on, wipLimit: 2 },
      sessions: [
        finished('a', 'octo/shop#8'),
        finished('done', 'octo/shop#6'),
        finished('removed', 'octo/shop#7', { removedAt: '2026-12-01T00:00:00.000Z' }),
        finished('click', 'octo/shop#7', { startedBy: undefined })
      ]
    })
    await t.pilot.run('p1')
    expect(started(t.fakes)).toEqual(['octo/shop#1'])
  })

  it('starts nothing while a Plan queue runs, but still ends a merged session', async () => {
    const cleanUp = vi.fn<Ctx['cleanUp']>(async () => ({ removed: true }))
    const t = make([labeled(1), ticket({ key: 'octo/shop#9', number: 9, status: 'Done' })], {
      sessions: [session({ id: 'm', ticketKey: 'octo/shop#9', afterMerge: { from: 0 } })],
      over: { paused: () => true, cleanUp }
    })
    await t.pilot.run('p1')
    expect(t.fakes.start).not.toHaveBeenCalled()
    expect(cleanUp).toHaveBeenCalledWith('m', true)
  })

  it.each(['checkStart', 'checkReady', 'overlap', 'start'] as const)(
    'shows an error %s throws, and tries the ticket again once at the next sync',
    async (name) => {
      const t = make([labeled(1)], {
        fakes: {
          checkStart: vi.fn<Ctx['checkStart']>(async () => ({
            triage: false,
            problems: [],
            overlap: [],
            ready: true
          }))
        }
      })
      t.fakes[name].mockRejectedValueOnce(new Error('network down'))
      await t.pilot.run('p1')
      expect(t.failures()).toEqual([expect.objectContaining({ reason: 'network down' })])
      expect(t.failures()[0].seen).toBeUndefined()
      await t.pilot.run('p1')
      expect(t.fakes[name]).toHaveBeenCalledTimes(1)
      t.synced.get('p1')!.syncedAt = '2026-12-11T10:00:30.000Z'
      await t.pilot.run('p1')
      expect(t.fakes[name]).toHaveBeenCalledTimes(2)
      expect(t.sessions.map((s) => s.ticketKey)).toEqual(['octo/shop#1'])
    }
  )

  it('keeps a merged session whose saved draft or send makes it busy, even when finished', async () => {
    const cleanUp = vi.fn<Ctx['cleanUp']>(async () => ({ removed: true }))
    const s = session({ ticketKey: 'octo/shop#9', state: 'finished', afterMerge: { from: 0 } })
    const t = make([ticket({ key: 'octo/shop#9', number: 9, status: 'Done' })], {
      sessions: [s],
      over: { busy: async () => true, cleanUp }
    })
    await t.pilot.run('p1')
    expect(cleanUp).not.toHaveBeenCalled()
    expect(s.afterMerge).toBeDefined()
  })

  it('leaves an older session on the same worktree waiting while the newer one is busy', async () => {
    const cleanUp = vi.fn<Ctx['cleanUp']>(async () => ({ removed: true }))
    const old = session({
      id: 'old',
      ticketKey: 'octo/shop#9',
      state: 'finished',
      afterMerge: { from: 0 }
    })
    const newer = session({
      id: 'new',
      ticketKey: 'octo/shop#9',
      startedAt: '2026-10-25T00:00:00.000Z',
      afterMerge: { from: 0 }
    })
    let busy = true
    const t = make([ticket({ key: 'octo/shop#9', number: 9, status: 'Done' })], {
      sessions: [old, newer],
      over: { busy: async (s) => busy && s.id === 'new', cleanUp }
    })
    await t.pilot.run('p1')
    expect(cleanUp).not.toHaveBeenCalled()
    expect(old.afterMerge).toBeDefined()
    busy = false
    cleanUp.mockImplementation(async (id) => {
      t.sessions.find((s) => s.id === id)!.removedAt = '2026-12-11T10:00:00.000Z'
      return { removed: true }
    })
    await t.pilot.run('p1')
    expect(cleanUp.mock.calls.map((c) => c[0])).toEqual(['new', 'old'])
  })

  it('keeps the worktree of an older session when the newer one on it was sent a message', async () => {
    const cleanUp = vi.fn<Ctx['cleanUp']>(async () => ({ removed: true }))
    const old = session({
      id: 'old',
      ticketKey: 'octo/shop#9',
      state: 'finished',
      afterMerge: { from: 0 }
    })
    const newer = session({
      id: 'new',
      ticketKey: 'octo/shop#9',
      startedAt: '2026-10-25T00:00:00.000Z',
      afterMerge: { from: 0 }
    })
    const t = make([ticket({ key: 'octo/shop#9', number: 9, status: 'Done' })], {
      sessions: [old, newer],
      over: { prompted: async (s) => s.id === 'new', cleanUp }
    })
    await t.pilot.run('p1')
    await t.pilot.run('p1')
    expect(cleanUp).not.toHaveBeenCalled()
    expect(newer.afterMerge).toBeUndefined()
    expect(old.afterMerge).toBeUndefined()
  })

  it("drops an older session's cleanup at a later pass after the newer one was sent a message", async () => {
    const cleanUp = vi.fn<Ctx['cleanUp']>(async () => ({ removed: true }))
    const old = session({
      id: 'old',
      ticketKey: 'octo/shop#9',
      state: 'finished',
      afterMerge: { from: 0 }
    })
    const newer = session({
      id: 'new',
      ticketKey: 'octo/shop#9',
      startedAt: '2026-10-25T00:00:00.000Z'
    })
    const t = make([ticket({ key: 'octo/shop#9', number: 9, status: 'Done' })], {
      sessions: [old, newer],
      over: { cleanUp }
    })
    await t.pilot.run('p1')
    expect(cleanUp).not.toHaveBeenCalled()
    expect(old.afterMerge).toBeUndefined()
  })
})
