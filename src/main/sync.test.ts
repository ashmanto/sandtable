import { describe, expect, it, vi, type Mock } from 'vitest'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Project, SessionRecord, StartFailure, Ticket } from '../shared/types'
import type { MergedPr } from './github/merged'
import { createSync, type SyncApi, type Synced } from './sync'
import { project, session, tempDir, ticket } from './test/orchestrator'

const failure = (t: Ticket): string => `Couldn't move ${t.key}`

type Built = {
  sync: SyncApi
  tracker: Record<'tickets' | 'setColumn' | 'setAssignee' | 'details', Mock>
  synced: Map<string, Synced>
  setStartFailures: Mock
}

const build = (
  over: {
    clock?: () => Date
    startFailures?: StartFailure[]
    project?: Project
    sessions?: SessionRecord[]
  } = {}
): Built => {
  const tracker = {
    tickets: vi.fn(async (): Promise<Ticket[]> => [ticket()]),
    setColumn: vi.fn(async (): Promise<void> => undefined),
    setAssignee: vi.fn(async (): Promise<void> => undefined),
    details: vi.fn()
  }
  const synced = new Map<string, Synced>()
  const setStartFailures = vi.fn()
  const sync = createSync({
    deps: { mergedPullRequests: vi.fn(async (): Promise<MergedPr[]> => []) },
    now: over.clock ?? (() => new Date('2026-11-11T00:00:00Z')),
    projects: () => [over.project ?? project],
    sessions: () => over.sessions ?? [],
    routines: () => [],
    startFailures: () => over.startFailures ?? [],
    setStartFailures,
    synced,
    mergedPrs: new Map(),
    projectById: () => over.project ?? project,
    trackerFor: () => tracker as never,
    stampOf: async () => null,
    tracked: () => false,
    keepDoneDaysOf: () => 14,
    persist: async () => undefined,
    persistCache: () => undefined,
    changed: () => undefined,
    clearFixedFolders: async () => false,
    clearCaughtUp: async () => undefined,
    ticketId: (projectId, ticketKey) => `${projectId} ${ticketKey}`,
    syncedTicket: (projectId, ticketKey) =>
      synced.get(projectId)!.tickets.find((t) => t.key === ticketKey)!,
    onSync: () => undefined,
    autoOn: () => false,
    autoPrFindings: async () => undefined,
    autopilot: () => undefined,
    stalls: () => undefined
  })
  return { sync, tracker, synced, setStartFailures }
}

describe('createSync', () => {
  it("records where a merged Autopilot session's events file ended at the sync that saw the merge", async () => {
    const eventsFile = join(tempDir('st-ev-'), 's1.jsonl')
    writeFileSync(eventsFile, 'x'.repeat(30))
    const s = session({ eventsFile })
    const { sync, tracker } = build({ project: { ...project, autopilot: true }, sessions: [s] })
    tracker.tickets.mockResolvedValueOnce([
      ticket({ status: 'Done', mergedAt: '2026-10-25T00:00:00Z' })
    ])
    await sync.sync('p1')
    expect(s.afterMerge).toEqual({ from: 30 })
  })

  it("starts a merged Autopilot session's events from 0 when its file can't be read", async () => {
    const s = session({ eventsFile: 'bad\0path' })
    const { sync, tracker } = build({ project: { ...project, autopilot: true }, sessions: [s] })
    tracker.tickets.mockResolvedValueOnce([
      ticket({ status: 'Done', mergedAt: '2026-10-25T00:00:00Z' })
    ])
    await sync.sync('p1')
    expect(s.afterMerge).toEqual({ from: 0 })
  })

  it('writes into the shared synced map', async () => {
    const { sync, synced } = build()
    expect(await sync.sync('p1')).toBeNull()
    expect(synced.get('p1')?.tickets).toEqual([ticket()])
  })

  it('drops a sync that started before the last applied one', async () => {
    let t = 0
    const { sync, tracker, synced } = build({ clock: () => new Date(++t) })
    let release!: (x: Ticket[]) => void
    tracker.tickets.mockReturnValueOnce(new Promise((r) => (release = r)))
    tracker.tickets.mockResolvedValueOnce([ticket({ title: 'second' })])
    const first = sync.sync('p1')
    await sync.sync('p1')
    release([ticket({ title: 'first' })])
    await first
    expect(synced.get('p1')?.tickets.map((x) => x.title)).toEqual(['second'])
  })

  it('reapplies a pending move to fresh tickets', async () => {
    const { sync, tracker, synced } = build()
    await sync.sync('p1')
    tracker.setColumn.mockReturnValueOnce(new Promise(() => undefined))
    void sync.moveTicket(project, ticket().key, 'done', failure)
    await sync.sync('p1')
    expect(synced.get('p1')?.tickets[0].status).toBe('Done')
  })

  it('rolls back a failed move and records the error', async () => {
    const { sync, tracker, synced } = build()
    await sync.sync('p1')
    tracker.setColumn.mockRejectedValueOnce(new Error('nope'))
    await expect(sync.moveTicket(project, ticket().key, 'done', failure)).rejects.toThrow('nope')
    expect(synced.get('p1')?.tickets[0].status).toBe('Todo')
    expect(synced.get('p1')?.error).toBe(`${failure(ticket())}: nope`)
  })

  it('prunes start failures through the setter', async () => {
    const gone = { projectId: 'p1', ticketKey: 'octo/shop#9', at: '', reason: 'x', repo: null }
    const { sync, setStartFailures } = build({ startFailures: [gone] })
    await sync.sync('p1')
    expect(setStartFailures).toHaveBeenCalledWith([])
  })

  it('prunes start failures of done and not-planned tickets, and keeps open ones', async () => {
    const fail = (ticketKey: string): StartFailure => ({
      projectId: 'p1',
      ticketKey,
      at: '',
      reason: 'Blocked by #1',
      repo: null
    })
    const { sync, tracker, setStartFailures } = build({
      startFailures: [fail('o/r#1'), fail('o/r#2'), fail('o/r#3')]
    })
    tracker.tickets.mockResolvedValueOnce([
      ticket({ key: 'o/r#1', status: 'Done' }),
      ticket({ key: 'o/r#2', status: 'Todo', notPlanned: true }),
      ticket({ key: 'o/r#3' })
    ])
    await sync.sync('p1')
    expect(setStartFailures).toHaveBeenCalledWith([fail('o/r#3')])
  })

  it("resetSource drops the project's moves", async () => {
    const { sync, synced } = build()
    await sync.sync('p1')
    await sync.moveTicket(project, ticket().key, 'done', failure)
    sync.resetSource('p1')
    await sync.sync('p1')
    expect(synced.get('p1')?.tickets[0].status).toBe('Todo')
  })
})
