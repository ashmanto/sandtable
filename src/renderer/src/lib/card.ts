import {
  AlarmClock,
  CircleAlert,
  CircleCheck,
  CircleCheckBig,
  CircleDashed,
  CircleDot,
  CirclePause,
  CircleX,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  Hourglass,
  OctagonPause,
  ScanSearch,
  TriangleAlert
} from 'lucide-react'
import { IN_PROGRESS_LABEL } from '../../../shared/columns'
import { serviceOf } from '../../../shared/repo'
import { dayClock, resetsText } from '../../../shared/sessionStatus'
import { isSnoozed, STATE_LABELS, type CardState } from '../../../shared/sessions'
import { duration } from './usage'
import type { PrStage, Project, SessionRecord, Ticket } from '../../../shared/types'

export type { CardState }

/** Each card state's word, icon, and fill color, empty for the hollow Done, session open. */
export const stateLook: Record<
  CardState,
  { label: string; icon: typeof CircleDot; color: string }
> = {
  needsYou: { label: STATE_LABELS.needsYou, icon: CircleAlert, color: 'bg-amber' },
  idle: { label: STATE_LABELS.idle, icon: CirclePause, color: 'bg-fg-2' },
  running: { label: STATE_LABELS.running, icon: CircleDot, color: 'bg-blue' },
  reviewing: { label: STATE_LABELS.reviewing, icon: ScanSearch, color: 'bg-blue' },
  done: { label: STATE_LABELS.done, icon: CircleCheckBig, color: 'bg-added' },
  finished: { label: STATE_LABELS.finished, icon: CircleCheck, color: 'bg-neutral' },
  limitReached: { label: STATE_LABELS.limitReached, icon: Hourglass, color: 'bg-fg-2' },
  apiError: { label: STATE_LABELS.apiError, icon: TriangleAlert, color: 'bg-danger' },
  doneOpen: { label: STATE_LABELS.doneOpen, icon: CircleDashed, color: '' },
  cantStart: { label: STATE_LABELS.cantStart, icon: CircleX, color: 'bg-danger' },
  stalled: { label: STATE_LABELS.stalled, icon: OctagonPause, color: 'bg-danger' },
  snoozed: { label: STATE_LABELS.snoozed, icon: AlarmClock, color: 'bg-fg-2' }
}

/** A state's words, with a plan limit's reset time when the session has one, how long it has stalled, or when its snooze ends. */
export const stateWords = (
  state: CardState,
  { stop, stall, snooze }: Pick<SessionRecord, 'stop' | 'stall' | 'snooze'> = {},
  now = new Date()
): string =>
  state === 'limitReached' && stop?.resetsAt
    ? `${stateLook[state].label} · ${resetsText(stop.resetsAt, now)}`
    : state === 'stalled' && stall
      ? `${stateLook[state].label} · ${duration(now.getTime() - Date.parse(stall.since))}`
      : state === 'snoozed' && snooze
        ? `${stateLook[state].label} · Until ${dayClock(new Date(snooze.until), now)}`
        : stateLook[state].label

/** Another project's session state as this board shows it: Done, session open while the ticket is in Done here. */
export const elsewhereState = (session: SessionRecord, done: boolean): CardState =>
  done ? 'doneOpen' : isSnoozed(session) ? 'snoozed' : session.state

/** A state that has a session count. */
export type Counted =
  'needsYou' | 'running' | 'reviewing' | 'idle' | 'done' | 'doneOpen' | 'limitReached' | 'snoozed'

/** A state's session count in words: "2 running". */
export const countLabel: Record<Counted, (n: number) => string> = {
  needsYou: (n) => `${n} ${n === 1 ? 'needs' : 'need'} you`,
  running: (n) => `${n} running`,
  reviewing: (n) => `${n} reviewing`,
  idle: (n) => `${n} idle`,
  done: (n) => `${n} done`,
  doneOpen: (n) => `${n} done, session open`,
  limitReached: (n) => `${n} at ${n === 1 ? 'its' : 'their'} limit`,
  snoozed: (n) => `${n} snoozed`
}

/** A ticket's labels without Sandtable's own `sandtable: in progress`. */
export const shownLabels = (ticket: Pick<Ticket, 'labels'>): Ticket['labels'] =>
  ticket.labels.filter((l) => l.name !== IN_PROGRESS_LABEL.name)

/** The shape of a board card: padding, hairline, hover and press fills, and focus ring. */
export const cardClass =
  'group/card highlight flex scroll-mt-12 cursor-default flex-col gap-1.5 rounded-card bg-card p-3 text-card-foreground inset-ring inset-ring-border outline-none hover:bg-card-hover [&:active:not(:has(button:active,a:active,textarea:active))]:bg-popover focus-ring'

/** Each pull request state's word, icon, and chip colors. */
export const prLook = {
  open: { label: 'Open', icon: GitPullRequest, className: 'bg-blue-soft text-blue' },
  merged: { label: 'Merged', icon: GitMerge, className: 'bg-neutral-soft text-foreground' },
  closed: { label: 'Closed', icon: GitPullRequestClosed, className: 'bg-neutral-soft text-fg-3' }
}

/** Each open pull request stage's word and chip colors. */
export const stageLook: Record<PrStage, { label: string; className: string }> = {
  open: { label: 'PR open', className: 'bg-blue-soft text-blue' },
  conflicts: { label: 'Conflicts', className: 'bg-danger-soft text-danger' },
  checksFailing: { label: 'Checks failing', className: 'bg-danger-soft text-danger' },
  changesRequested: { label: 'Changes requested', className: 'bg-amber-soft text-amber' },
  readyToMerge: { label: 'Ready to merge', className: 'bg-added-soft text-added' }
}

/** Where a ticket that isn't on the board opens: "on GitHub" or "in Linear". */
export const opensIn = (project: Project): string =>
  serviceOf(project) === 'GitHub' ? 'on GitHub' : `in ${serviceOf(project)}`
