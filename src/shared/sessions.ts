import { columnFor } from './columns'
import { isTrackerKey, parseTicketKey, sameRepo } from './repo'
import type { Project, ProjectRepo, SessionRecord, SessionState, StatusMap, Ticket } from './types'

/** A card or ticket state: a session state, a done ticket whose session is open, a failed folder check, or a snooze. */
export type CardState = SessionState | 'doneOpen' | 'cantStart' | 'stalled' | 'snoozed'

/** Each card state's word, as the board shows it. */
export const STATE_LABELS: Record<CardState, string> = {
  needsYou: 'Needs you',
  idle: 'Idle',
  running: 'Running',
  reviewing: 'Reviewing',
  done: 'Done',
  finished: 'Finished',
  limitReached: 'Limit reached',
  apiError: 'API error',
  doneOpen: 'Done, session open',
  cantStart: "Can't start",
  stalled: 'Stalled',
  snoozed: 'Snoozed'
}

/** How long an Autopilot session stays at Needs you before it counts as stalled. */
export const STALL_MS = 600_000

/** True while a session is snoozed: Idle with a snooze to end. */
export const isSnoozed = (s: Pick<SessionRecord, 'state' | 'snooze'>): boolean =>
  s.state === 'idle' && !!s.snooze

/** A session's state as a card shows it: Stalled at Needs you once it has a reason, and Snoozed at Idle with a snooze. */
export const shownStateOf = (s: Pick<SessionRecord, 'state' | 'stall' | 'snooze'>): CardState =>
  s.state === 'needsYou' && s.stall?.reason ? 'stalled' : isSnoozed(s) ? 'snoozed' : s.state

/** Autopilot's start order: by priority, then oldest first, with unprioritized tickets last. */
export const byPriority = (a: Ticket, b: Ticket): number =>
  (a.priority ?? Infinity) - (b.priority ?? Infinity) || a.createdAt.localeCompare(b.createdAt)

/** The `startedBy` of a session Autopilot started. */
export const AUTOPILOT = 'autopilot'

/** The label that marks a ticket for Autopilot when the project names none. */
export const AUTOPILOT_LABEL = 'autopilot'

/** The label that marks a ticket for Autopilot in `p`. */
export const autopilotLabelOf = (p: Pick<Project, 'autopilotLabel'>): string =>
  p.autopilotLabel ?? AUTOPILOT_LABEL

/** Whether a ticket has `p`'s Autopilot label, matched without case. */
export const hasAutopilotLabel = (
  t: { labels: { name: string }[] },
  p: Pick<Project, 'autopilotLabel'>
): boolean => t.labels.some((l) => l.name.toLowerCase() === autopilotLabelOf(p).toLowerCase())

/** The most live ticket sessions Autopilot keeps when the project sets no limit. */
export const AUTOPILOT_WIP = 2

/** The highest work in progress limit a project can set. */
export const MAX_WIP = 10

/** The most bytes of text Sandtable passes to claude as a first message. */
export const MAX_BODY_BYTES = 10000

/** True when `message` is over MAX_BODY_BYTES in UTF-8. */
export const tooLong = (message: string): boolean =>
  new TextEncoder().encode(message).length > MAX_BODY_BYTES

/** True while the session's tmux is running. */
export const isLive = (s: SessionRecord): boolean => s.state !== 'finished'

/** A session's token cap: the larger of its project's cap and its raised cap, or none when the project has no cap. */
export const tokenCapOf = (
  project: Pick<Project, 'tokenCap'> | undefined,
  s: Pick<SessionRecord, 'tokenCap'>
): number | undefined =>
  project?.tokenCap ? Math.max(project.tokenCap, s.tokenCap ?? 0) : undefined

/** The folder a session runs in: its first worktree, or the repo folder. */
export const sessionDir = (s: SessionRecord): string | undefined => s.worktrees[0] ?? s.checkout

/** The project repos a session's worktrees, or its checkout, are in, main first. */
export const sessionRepos = (repos: ProjectRepo[], s: SessionRecord): ProjectRepo[] =>
  (s.checkout ? [s.checkout] : s.worktrees).flatMap(
    (dir) => repos.find((r) => r.path === dir || dir.startsWith(`${r.path}-wt.noindex/`)) ?? []
  )

/** The repo a session works in: its GitHub ticket's repo, else its main worktree's or checkout's, else the project's first. */
export const sessionRepo = (repos: ProjectRepo[], s: SessionRecord): string =>
  (s.ticketKey && !isTrackerKey(s.ticketKey) ? parseTicketKey(s.ticketKey).repo : undefined) ??
  (sessionRepos(repos, s)[0] ?? repos[0])?.github ??
  ''

/** Whether automatic review runs for a session, or for a new one in project `p`. */
export const autoReviewOn = (
  p: Pick<Project, 'autoReview'>,
  s?: Pick<SessionRecord, 'autoReview'>
): boolean => s?.autoReview?.on ?? !!p.autoReview

/** Whether Continue after limit resets is on for a session: its own choice, or else its project's. */
export const continueOn = (
  p: Pick<Project, 'continueAfterLimit'>,
  s: Pick<SessionRecord, 'continueAfterLimit'>
): boolean => s.continueAfterLimit ?? !!p.continueAfterLimit

/** The extra repos a new session on a ticket starts with: the previous session's, minus its old main and the new `mainRepo`. */
export const previousExtras = (
  repos: ProjectRepo[],
  previous: SessionRecord | undefined,
  mainRepo: string | undefined
): string[] =>
  previous && !previous.checkout
    ? sessionRepos(repos, { ...previous, worktrees: previous.worktrees.slice(1) })
        .map((r) => r.github)
        .filter((g) => !mainRepo || !sameRepo(g, mainRepo))
    : []

/** The repo folder's name for a worktree in `<repo>-wt.noindex/`. */
export const repoName = (worktree: string): string =>
  (worktree.split('/').slice(-2, -1)[0] ?? worktree).replace(/-wt\.noindex$/, '')

/** The repo name of one of a session's folders: a worktree's repo, or the checkout folder's name. */
export const folderRepo = (s: SessionRecord, dir: string): string =>
  s.worktrees.length > 0 ? repoName(dir) : (dir.split('/').pop() ?? dir)

/** A ticket's sessions, newest first by start time. */
export const ticketSessions = (sessions: SessionRecord[], ticketKey: string): SessionRecord[] =>
  sessions
    .filter((s) => s.ticketKey === ticketKey)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))

/** The newest session of a ticket, by start time. */
export const currentSession = (
  sessions: SessionRecord[],
  ticketKey: string
): SessionRecord | undefined => ticketSessions(sessions, ticketKey)[0]

/** A live session on a ticket in another project, and that project. */
export type Elsewhere = { session: SessionRecord; project: Project }

/** The newest of another project's live sessions on the ticket, unless it has a live one of its own. */
export function elsewhereOf(
  elsewhere: SessionRecord[],
  projects: Project[],
  ticketKey: string,
  own: SessionRecord | undefined
): Elsewhere | undefined {
  if (own && isLive(own)) return undefined
  const session = currentSession(elsewhere, ticketKey)
  const project = session && projects.find((p) => p.id === session.projectId)
  return session && project ? { session, project } : undefined
}

/** True when the session is still live but its ticket is in Done. */
export const isDoneOpen = (
  session: SessionRecord,
  ticket: { status: string | null } | undefined,
  map: StatusMap
): boolean => isLive(session) && !!ticket && columnFor(ticket.status, map) === 'done'

/** The sessions without a ticket that are still listed: not removed. */
export const listedSessions = (sessions: SessionRecord[]): SessionRecord[] =>
  sessions.filter((s) => !s.ticketKey && !s.removedAt)

/** An action a ticket's card or view offers. */
export type TicketAction = 'chooseFolder' | 'start' | 'resume' | 'removeWorktree' | 'endSession'

/** Each ticket action's button label and the label it reads while it works. */
export const actionLabels: Record<TicketAction, [label: string, busy: string]> = {
  chooseFolder: ['Choose folder…', 'Checking folder'],
  start: ['Start', 'Starting'],
  resume: ['Resume', 'Resuming'],
  removeWorktree: ['Remove worktree', 'Removing'],
  endSession: ['End session and remove worktree', 'Ending session']
}

/** The actions a ticket's state allows, the card's one first, as DESIGN.md lists them; no Start or Resume while another project has a live session on it. */
export function ticketActions({
  elsewhere,
  ...state
}: {
  session: SessionRecord | undefined
  done: boolean
  hasRepo: boolean
  blocked: boolean
  elsewhere?: boolean
}): TicketAction[] {
  const actions = stateActions(state)
  return elsewhere ? actions.filter((a) => a !== 'start' && a !== 'resume') : actions
}

function stateActions({
  session,
  done,
  hasRepo,
  blocked
}: {
  session: SessionRecord | undefined
  done: boolean
  hasRepo: boolean
  blocked: boolean
}): TicketAction[] {
  if (blocked) return ['chooseFolder']
  if (!session || session.removedAt) return hasRepo && !done ? ['start'] : []
  if (isLive(session)) return done ? ['endSession'] : []
  return done ? ['removeWorktree', 'resume'] : ['resume', 'removeWorktree']
}
