import { columnFor } from '../shared/columns'
import { messageOf } from '../shared/errors'
import { folderErrorRepo, ticketLabel } from '../shared/repo'
import {
  AUTOPILOT,
  AUTOPILOT_WIP,
  byPriority,
  hasAutopilotLabel,
  isDoneOpen,
  isLive
} from '../shared/sessions'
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

/** Starts an Autopilot project's labeled To do tickets through the Start checks, up to its limit. */
export function createAutopilot(ctx: {
  now: () => Date
  stopped: () => boolean
  paused: (projectId: string) => boolean
  projects: () => Project[]
  sessions: () => SessionRecord[]
  synced: Map<string, { tickets: Ticket[]; syncedAt: string | null }>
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
    if (await ctx.busy(s)) return
    if (s.afterMerge !== after) return
    const result = await ctx.cleanUp(s.id, isLive(s)).catch(() => null)
    if (!result) return
    delete s.afterMerge
    if (!result.removed) s.startWarning = `Autopilot couldn't remove the worktree: ${result.reason}`
    await ctx.persist().catch(() => undefined)
    ctx.changed(s.projectId)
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
      const newer = ours().filter(
        (n) =>
          n.startedAt > s.startedAt &&
          !n.removedAt &&
          n.worktrees.some((w) => s.worktrees.includes(w))
      )
      if (newer.some((n) => !n.afterMerge)) {
        delete s.afterMerge
        void ctx.persist().catch(() => undefined)
      }
      if (newer.length) continue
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
    const open = (): Project | undefined => {
      const project = ctx.projects().find((p) => p.id === projectId)
      if (ctx.stopped() || !project?.autopilot || ctx.paused(projectId)) return
      const map = ctx.statusMapOf(project)
      const working = ours().flatMap((s) => {
        const t = s.ticketKey ? ticketOf(s.ticketKey) : undefined
        const unfinished =
          s.startedBy === AUTOPILOT && !s.removedAt && !!t && columnFor(t.status, map) !== 'done'
        return s.ticketKey && (isLive(s) ? !isDoneOpen(s, t, map) : unfinished) ? [s.ticketKey] : []
      })
      const count = new Set([...working, ...ctx.busyKeys(projectId).starting]).size
      return count < (project.wipLimit ?? AUTOPILOT_WIP) ? project : undefined
    }
    const eligible = (key: string): { project: Project; t: Ticket } | undefined => {
      const project = open()
      const t = ticketOf(key)
      if (!project || !t || taken(key) || !hasAutopilotLabel(t, project)) return
      return columnFor(t.status, ctx.statusMapOf(project)) === 'todo' ? { project, t } : undefined
    }
    const refuse = (t: Ticket, reason: string, seen: string | undefined, since: string): void => {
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
          ...(seen !== undefined && { seen })
        }
      ])
      void ctx.persist().catch(() => undefined)
      ctx.changed(projectId)
    }
    const refusal = async (project: Project, t: Ticket, check: StartCheck): Promise<string> => {
      const label = ticketLabel(t)
      if (check.triage) return `${label} needs an area label first`
      if (check.problems.length) return check.problems.join('\n')
      const repo = t.repo || (project.repos.length === 1 ? project.repos[0].github : '')
      if (!repo) return 'Choose the repo for this ticket'
      if (check.ready) {
        const gaps = await ctx.checkReady(project.id, t.key)
        if (gaps.length) return gapsText(label, gaps)
      }
      const overlaps = await ctx.overlap(project.id, t.key, [])
      if (overlaps.length) return overlapText(label, overlaps)
      if (eligible(t.key)) await ctx.start(project.id, t.key, repo)
      return ''
    }
    const keys = [...(ctx.synced.get(projectId)?.tickets ?? [])].sort(byPriority).map((t) => t.key)
    for (const key of keys) {
      if (!open()) return
      const found = eligible(key)
      if (!found) continue
      const { project, t } = found
      const since = ctx.now().toISOString()
      const failed = ctx
        .startFailures()
        .find((f) => f.projectId === projectId && f.ticketKey === key)
      const syncedAt = ctx.synced.get(projectId)?.syncedAt
      if (failed && failed.seen === undefined && syncedAt && failed.at >= syncedAt) continue
      try {
        const check = await ctx.checkStart(projectId, key)
        const seen = seenOf(t, check)
        if (failed?.seen === seen) continue
        const reason = await refusal(project, t, check)
        if (reason) refuse(t, reason, seen, since)
      } catch (err) {
        refuse(t, messageOf(err), undefined, since)
      }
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
