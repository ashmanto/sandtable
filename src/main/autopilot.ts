import { columnFor } from '../shared/columns'
import { messageOf } from '../shared/errors'
import { folderErrorRepo, ticketLabel } from '../shared/repo'
import { AUTOPILOT_WIP, hasAutopilotLabel, isDoneOpen, isLive } from '../shared/sessions'
import type {
  Overlap,
  Project,
  RemoveResult,
  SessionRecord,
  StartCheck,
  StartFailure,
  StatusMap,
  Ticket
} from '../shared/types'
import { gapsText, overlapText } from './sessions/cliCommands'

const seenOf = (t: Ticket, check: StartCheck): string =>
  [t.updatedAt, ...t.blockedBy.map((b) => b.key), '|', ...check.overlap.map((o) => o.key)].join(' ')

const byPriority = (a: Ticket, b: Ticket): number =>
  (a.priority ?? Infinity) - (b.priority ?? Infinity) || a.createdAt.localeCompare(b.createdAt)

/** Starts an Autopilot project's labeled To do tickets through the Start checks, up to its limit. */
export function createAutopilot(ctx: {
  now: () => Date
  stopped: () => boolean
  projects: () => Project[]
  sessions: () => SessionRecord[]
  synced: Map<string, { tickets: Ticket[] }>
  statusMapOf: (p: Project) => StatusMap
  busyKeys: (projectId: string) => { starting: string[]; checking: string[] }
  startFailures: () => StartFailure[]
  setStartFailures: (failures: StartFailure[]) => void
  persist: () => Promise<void>
  changed: (projectId: string) => void
  checkStart: (projectId: string, ticketKey: string) => Promise<StartCheck>
  checkReady: (projectId: string, ticketKey: string) => Promise<string[]>
  overlap: (projectId: string, ticketKey: string, exclude: string[]) => Promise<Overlap[]>
  start: (projectId: string, ticketKey: string, mainRepo: string) => Promise<void>
  eventsSize: (s: SessionRecord) => Promise<number>
  prompted: (s: SessionRecord, from: number) => Promise<boolean>
  busy: (s: SessionRecord) => Promise<boolean>
  cleanUp: (sessionId: string, end: boolean) => Promise<RemoveResult>
}): { run: (projectId: string) => Promise<void> } {
  const running = new Set<string>()

  const endMerged = async (s: SessionRecord, done: boolean): Promise<void> => {
    const after = s.afterMerge!
    const drop = (): void => {
      delete s.afterMerge
      void ctx.persist().catch(() => undefined)
    }
    if (!done) return drop()
    if (after.from === undefined) {
      after.from = await ctx.eventsSize(s)
      void ctx.persist().catch(() => undefined)
    } else if (await ctx.prompted(s, after.from)) return drop()
    if (isLive(s) && (await ctx.busy(s))) return
    if (s.afterMerge !== after) return
    const result = await ctx.cleanUp(s.id, isLive(s)).catch(() => null)
    if (!result) return
    delete s.afterMerge
    if (!result.removed) s.startWarning = `Autopilot couldn't remove the worktree: ${result.reason}`
    await ctx.persist().catch(() => undefined)
    ctx.changed(s.projectId)
  }

  const tryStart = async (project: Project, t: Ticket, check: StartCheck): Promise<void> => {
    const label = ticketLabel(t)
    if (check.triage) throw new Error(`${label} needs an area label first`)
    if (check.problems.length) throw new Error(check.problems.join('\n'))
    const repo = t.repo || (project.repos.length === 1 ? project.repos[0].github : '')
    if (!repo) throw new Error('Choose the repo for this ticket')
    if (check.ready) {
      const gaps = await ctx.checkReady(project.id, t.key)
      if (gaps.length) throw new Error(gapsText(label, gaps))
    }
    const overlaps = await ctx.overlap(project.id, t.key, [])
    if (overlaps.length) throw new Error(overlapText(label, overlaps))
    await ctx.start(project.id, t.key, repo)
  }

  const pass = async (projectId: string): Promise<void> => {
    const ours = (): SessionRecord[] => ctx.sessions().filter((s) => s.projectId === projectId)
    const ticketOf = (key: string): Ticket | undefined =>
      ctx.synced.get(projectId)?.tickets.find((t) => t.key === key)
    const merged = ours()
      .filter((s) => s.afterMerge)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    for (const s of merged) {
      const project = ctx.projects().find((p) => p.id === projectId)
      if (ctx.stopped() || !project) return
      const t = ticketOf(s.ticketKey!)
      await endMerged(
        s,
        !!project.autopilot &&
          !s.removedAt &&
          !!t &&
          columnFor(t.status, ctx.statusMapOf(project)) === 'done'
      )
    }
    const taken = (key: string): boolean => {
      const { starting, checking } = ctx.busyKeys(projectId)
      return (
        ours().some((s) => s.ticketKey === key && !s.removedAt) ||
        starting.includes(key) ||
        checking.includes(key)
      )
    }
    const refuse = (t: Ticket, reason: string, seen: string, since: string): void => {
      if (taken(t.key) || !ctx.projects().some((p) => p.id === projectId)) return
      const all = ctx.startFailures()
      const mine = (f: StartFailure): boolean => f.projectId === projectId && f.ticketKey === t.key
      const fresh = all.find((f) => mine(f) && f.at >= since)
      ctx.setStartFailures([
        ...all.filter((f) => !mine(f)),
        {
          ...(fresh ?? { repo: folderErrorRepo(reason) }),
          projectId,
          ticketKey: t.key,
          at: ctx.now().toISOString(),
          reason,
          seen
        }
      ])
      void ctx.persist().catch(() => undefined)
      ctx.changed(projectId)
    }
    const keys = [...(ctx.synced.get(projectId)?.tickets ?? [])].sort(byPriority).map((t) => t.key)
    for (const key of keys) {
      const project = ctx.projects().find((p) => p.id === projectId)
      if (ctx.stopped() || !project?.autopilot) return
      const map = ctx.statusMapOf(project)
      const live = ours().flatMap((s) =>
        s.ticketKey && isLive(s) && !isDoneOpen(s, ticketOf(s.ticketKey), map) ? [s.ticketKey] : []
      )
      const working = new Set([...live, ...ctx.busyKeys(projectId).starting]).size
      if (working >= (project.wipLimit ?? AUTOPILOT_WIP)) return
      const t = ticketOf(key)
      if (!t || columnFor(t.status, map) !== 'todo' || !hasAutopilotLabel(t, project) || taken(key))
        continue
      const since = ctx.now().toISOString()
      let seen = ''
      await ctx
        .checkStart(projectId, key)
        .then((check) => {
          seen = seenOf(t, check)
          const refused = ctx
            .startFailures()
            .some((f) => f.projectId === projectId && f.ticketKey === key && f.seen === seen)
          return refused ? undefined : tryStart(project, t, check)
        })
        .catch((err) => refuse(t, messageOf(err), seen, since))
    }
  }

  return {
    async run(projectId) {
      if (running.has(projectId)) return
      running.add(projectId)
      try {
        await pass(projectId)
      } finally {
        running.delete(projectId)
      }
    }
  }
}
