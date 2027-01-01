import { Check, GitBranch, MessagesSquare, SquareTerminal } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useLiveUsage } from '@/hooks/useLiveUsage'
import { useRun } from '@/hooks/useRun'
import { useSessionStatus } from '@/hooks/useSessionStatus'
import { badgeClass } from '@/components/ui/badge'
import { stageLook } from '@/lib/card'
import { useSessionView } from '@/lib/sessionView'
import { duration, hasPrice, money, totalTokens } from '@/lib/usage'
import { cn, plural, textLink, visible } from '@/lib/utils'
import { isWeb } from '@/lib/webTransport'
import { AUTOPILOT, folderRepo, isLive, tokenCapOf } from '../../../shared/sessions'
import { appName, isApp } from '../../../shared/editors'
import {
  LIMIT_WARN,
  contextFull,
  reached,
  unexpired,
  type SessionStatus
} from '../../../shared/sessionStatus'
import { clock } from '../../../shared/time'
import type {
  ConversationEntry,
  Project,
  PullRequestState,
  SessionRecord,
  TranscriptFacts
} from '../../../shared/types'
import { ActivityPill } from './Activity'
import { RemoteToggle } from './RemoteToggle'
import { AutoReviewToggle } from './AutoReviewToggle'
import { LimitToggle } from './LimitToggle'
import { SandboxLabel } from './SandboxLabel'
import { Tip } from './Tip'
import { Segmented } from './Segmented'
import { CardUsage, Estimate, Num } from './Usage'

/** What the Gauges panel shows: the session, its project, what its transcript says, whether it's a done ticket's open session, which shows no latest step, and whether to leave out the View switch. */
export type GaugesPanelProps = {
  session: SessionRecord
  project: Project
  facts: TranscriptFacts
  entries: ConversationEntry[]
  onOpenChanges?: () => void
  doneOpen?: boolean
  hideView?: boolean
  onProjectSaved?: () => void
}

const since = (iso: string): number => Date.now() - Date.parse(iso)
const near = (s: SessionStatus | null, live: boolean): string | null =>
  s?.contextPct != null && contextFull(s.contextPct)
    ? 'Nearly full'
    : live &&
        [s?.fiveHour ?? null, s?.sevenDay ?? null].some(
          (w) => unexpired(w) && reached(w.pct, LIMIT_WARN)
        )
      ? 'Near limit'
      : null

const tile = 'flex min-w-0 flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left ring-1 ring-line'
const figure = 'text-figure font-medium text-foreground'

function Section({
  title,
  aside,
  children
}: {
  title: string
  aside?: string
  children: React.ReactNode
}): React.JSX.Element {
  const id = useId()
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <div className="flex justify-between gap-2 text-fg-3">
        <h3 id={id} className="font-normal">
          {title}
        </h3>
        {aside && <span className="tabular-nums">{aside}</span>}
      </div>
      {children}
    </section>
  )
}

const Tile = ({
  value,
  label,
  onClick
}: {
  value: React.ReactNode
  label: React.ReactNode
  onClick?: () => void
}): React.JSX.Element => {
  const inner = (
    <>
      <span className={figure}>{value}</span>
      <span className="text-fg-3">{label}</span>
    </>
  )
  return onClick ? (
    <button
      type="button"
      onClick={onClick}
      className={cn(tile, 'highlight outline-none hover:bg-surface-3 focus-ring')}
    >
      {inner}
    </button>
  ) : (
    <div className={tile}>{inner}</div>
  )
}

const Kv = ({ k, children }: { k: string; children: React.ReactNode }): React.JSX.Element => (
  <div className="flex justify-between gap-2">
    <span className="shrink-0 text-fg-3">{k}</span>
    <span className="min-w-0 truncate text-right text-fg-2 tabular-nums">{children}</span>
  </div>
)

type Work = {
  files: number
  added: number
  removed: number
  prs: PullRequestState[]
  findings: number
}
const NO_WORK: Work = { files: 0, added: 0, removed: 0, prs: [], findings: 0 }

function useWork(id: string, running: boolean, removed: boolean): Work {
  const [work, setWork] = useState(NO_WORK)
  useEffect(() => {
    let on = true
    const { sessions } = window.sandtable
    void Promise.all([
      removed ? [] : sessions.changes(id).catch(() => []),
      sessions.pullRequests(id).catch(() => []),
      sessions.findings(id).catch(() => ({ findings: [] }))
    ]).then(([repos, prs, f]) => {
      const files = repos.flatMap((r) => r.files)
      const sum = (k: 'added' | 'removed'): number => files.reduce((n, x) => n + x[k], 0)
      if (on)
        setWork({
          files: files.length,
          added: sum('added'),
          removed: sum('removed'),
          prs,
          findings: f.findings.filter((x) => !x.proposed).length
        })
    })
    return () => {
      on = false
    }
  }, [id, running, removed])
  return work
}

function OpenFolder({
  session,
  project,
  folder,
  name,
  onProjectSaved
}: {
  session: SessionRecord
  project: Project
  folder: string
  name: string
  onProjectSaved?: () => void
}): React.JSX.Element {
  const { error, run } = useRun()
  const editor = isApp(project.editor) ? project.editor : undefined
  const open = (how: 'finder' | 'editor'): void =>
    void run(() => window.sandtable.sessions.openFolder(session.id, folder, how))
  const setEditor = (): void =>
    void run(async () => {
      const app = await window.sandtable.projects.pickEditor()
      if (!app) return
      await window.sandtable.projects.setEditor(project.id, app)
      onProjectSaved?.()
    })
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={cn(textLink, 'self-start')}
            aria-label={`Open in${name}`}
          >
            Open in
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={() => open('finder')}>Finder</DropdownMenuItem>
          {editor ? (
            <DropdownMenuItem onSelect={() => open('editor')}>{appName(editor)}</DropdownMenuItem>
          ) : (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={setEditor}>Set editor…</DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </>
  )
}

function Panel({
  session,
  project,
  facts,
  entries,
  onOpenChanges,
  doneOpen,
  hideView,
  onProjectSaved
}: GaugesPanelProps): React.JSX.Element {
  const status = useSessionStatus(session.id)
  const usage = useLiveUsage(session.id)
  const live = isLive(session)
  const work = useWork(session.id, session.state === 'running', !!session.removedAt)
  const all = usage ? totalTokens(usage) : 0
  const priced = !!usage && hasPrice(usage)
  const fallback = !priced && status?.costUsd != null ? money(status.costUsd) : null
  const gone = !live && !status
  const cap = tokenCapOf(project, session)
  const elapsed = gone ? null : (status?.durationMs ?? since(session.startedAt))
  const agents = live
    ? [
        ...entries.flatMap((e) =>
          e.kind === 'tool' && (e.name === 'Task' || e.name === 'Agent') && e.output === null
            ? [[e.name, e.summary]]
            : []
        ),
        ...(status?.background ?? []).map((b) => [b.type, b.description])
      ]
    : []
  const done = facts.todos.filter((t) => t.status === 'completed').length
  const last = facts.compactions.at(-1)
  const worktree = session.worktrees.length > 0
  const sandboxed = !!session.sandbox && !session.removedAt
  const folders = worktree ? session.worktrees : session.checkout ? [session.checkout] : []
  const [view, setView] = useSessionView()
  const viewId = useId()

  return (
    <div className="flex flex-col gap-5 text-xs">
      {(!hideView || !session.removedAt) && (
        <div className="flex flex-col gap-3 border-b border-line pb-4">
          {!hideView && (
            <div className="flex flex-col gap-1.5">
              <span id={viewId} className="text-fg-3">
                View
              </span>
              <Segmented
                aria-labelledby={viewId}
                className="w-fit"
                value={view}
                onChange={setView}
                options={[
                  [
                    'conversation',
                    <span key="c" className="flex items-center gap-1.5">
                      <MessagesSquare aria-hidden className="size-3.5" />
                      Conversation
                    </span>,
                    'Conversation'
                  ],
                  [
                    'terminal',
                    <span key="t" className="flex items-center gap-1.5">
                      <SquareTerminal aria-hidden className="size-3.5" />
                      Terminal
                    </span>,
                    'Terminal'
                  ]
                ]}
              />
            </div>
          )}
          {!session.removedAt && <RemoteToggle session={session} />}
          {!session.removedAt && <LimitToggle session={session} project={project} />}
          {!session.removedAt && session.ticketKey && (
            <AutoReviewToggle session={session} project={project} onOpenChanges={onOpenChanges} />
          )}
        </div>
      )}
      <ActivityPill session={doneOpen ? undefined : session} className="h-6 w-fit max-w-full" />
      {!live && <p className="text-fg-3">Finished</p>}
      <Section title="This session">
        <div className="grid grid-cols-2 gap-1.5 tabular-nums">
          {all > 0 && <Tile value={<Num n={all} />} label="Tokens" />}
          {priced && <Tile value={<Estimate usage={usage} />} label="Price" />}
          {elapsed !== null && <Tile value={duration(elapsed)} label="Elapsed" />}
          <Tile
            value={facts.compactions.length}
            label={[
              facts.compactions.length === 1 ? 'Compaction' : 'Compactions',
              last && clock(last)
            ]
              .filter(Boolean)
              .join(' · ')}
          />
        </div>
        {usage && cap && <CardUsage usage={usage} cap={cap} capped={session.capped} />}
        {fallback && <Kv k="Price">{fallback} API estimate</Kv>}
        {session.startedBy === AUTOPILOT && <Kv k="Started by">Autopilot</Kv>}
        {status?.apiDurationMs != null && <Kv k="API time">{duration(status.apiDurationMs)}</Kv>}
      </Section>
      {facts.todos.length > 0 && (
        <Section title="Claude's to-dos">
          <div className={cn(tile, 'gap-2 p-2.5')}>
            <div className="flex items-baseline justify-between gap-2">
              <span className={cn(figure, 'tabular-nums')}>
                {done} of {facts.todos.length}
              </span>
              <span className="text-fg-3">done</span>
            </div>
            <div aria-hidden className="h-1 overflow-hidden rounded-full bg-surface-3">
              <span
                className="block h-full rounded-full bg-fg-3"
                style={{ width: `${(done / facts.todos.length) * 100}%` }}
              />
            </div>
            <ul className="-mx-1 flex flex-col gap-0.5">
              {facts.todos.map((t, i) => (
                <li
                  key={i}
                  className={cn(
                    'flex items-start gap-2 rounded-md p-1 text-fg-2',
                    t.status === 'completed' && 'text-fg-3',
                    t.status === 'in_progress' && 'bg-neutral-soft font-medium text-foreground'
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      'mt-0.5 flex size-3 shrink-0 items-center justify-center rounded-full',
                      t.status === 'completed'
                        ? 'bg-fg-3 text-panel'
                        : t.status === 'in_progress'
                          ? 'ring-[1.25px] ring-fg-2 ring-inset'
                          : 'ring-[1.25px] ring-fg-4 ring-inset'
                    )}
                    style={
                      t.status === 'in_progress'
                        ? { background: 'conic-gradient(var(--fg-2) 50%, transparent 0)' }
                        : undefined
                    }
                  >
                    {t.status === 'completed' && <Check className="size-2.5" strokeWidth={3} />}
                  </span>
                  <span className={cn('min-w-0', t.status === 'completed' && 'line-through')}>
                    {visible(t.content)}
                    {t.status !== 'pending' && (
                      <span className="sr-only">
                        {t.status === 'completed' ? ' (done)' : ' (in progress)'}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </Section>
      )}
      {agents.length > 0 && (
        <Section title="Agents and tasks" aside={`${agents.length} running`}>
          <ul className={cn(tile, 'gap-0 divide-y divide-line py-1')}>
            {agents.map(([name, what], i) => (
              <li key={i} className="flex min-w-0 items-start gap-2 py-1.5">
                <span
                  aria-hidden
                  className="mt-[3px] size-2.5 shrink-0 animate-spin rounded-full border-[1.5px] border-line-2 border-t-fg-2 motion-reduce:animate-none"
                />
                <span className="flex min-w-0 flex-col">
                  <span className="font-mono font-medium text-foreground">{visible(name)}</span>
                  <span className="truncate text-fg-3">{visible(what)}</span>
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Work">
        <div className="grid grid-cols-2 gap-1.5 tabular-nums">
          <Tile
            value={plural(work.files, 'file')}
            label={
              <>
                <span className="text-added">+{work.added}</span>{' '}
                <span className="text-removed">−{work.removed}</span>
              </>
            }
            onClick={onOpenChanges}
          />
          <Tile
            value={work.findings || 'None'}
            label="Review findings"
            onClick={work.findings ? onOpenChanges : undefined}
          />
          {work.prs.map((p) => (
            <div
              key={`${p.repo}#${p.number}`}
              className={cn(tile, 'col-span-2 flex-row items-center justify-between gap-2')}
            >
              <span className="text-fg-2">
                Pull request{' '}
                <a href={p.url} target="_blank" rel="noreferrer" className={textLink}>
                  #{p.number}
                </a>
              </span>
              <span className={cn(badgeClass, stageLook[p.stage].className)}>
                {stageLook[p.stage].label}
              </span>
            </div>
          ))}
          <div className={cn(tile, 'col-span-2 gap-2 p-2.5')}>
            {worktree && session.branch && (
              <span className="flex w-fit max-w-full items-start gap-1.5 rounded-md bg-neutral-soft px-2 py-[3px] text-fg-2">
                <GitBranch aria-hidden className="mt-0.5 size-3 shrink-0" />
                <span className="min-w-0 font-mono wrap-anywhere">{visible(session.branch)}</span>
              </span>
            )}
            <div className="flex items-start justify-between gap-2">
              <span className="min-w-0 text-fg-2 wrap-anywhere">
                {folders.map((f) => folderRepo(session, f)).join(', ')}
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                <span className={cn(badgeClass, 'bg-neutral-soft font-normal text-fg-3')}>
                  {worktree
                    ? session.removedAt
                      ? 'Worktree removed'
                      : 'Worktree'
                    : 'Main checkout'}
                </span>
                {sandboxed && <SandboxLabel session={session} />}
              </span>
            </div>
            {folders.map((f) => (
              <div key={f} className="flex flex-col gap-0.5">
                <span className="font-mono text-fg-2 wrap-anywhere">{f}</span>
                {!session.removedAt && !isWeb() && (
                  <OpenFolder
                    session={session}
                    project={project}
                    folder={f}
                    name={folders.length > 1 ? `, ${folderRepo(session, f)}` : ''}
                    onProjectSaved={onProjectSaved}
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      </Section>
    </div>
  )
}

/** The session's gauges and facts in a 256 px column beside the conversation. */
export function GaugesPanel(props: GaugesPanelProps): React.JSX.Element {
  return (
    <aside aria-label="Session" className="w-64 shrink-0 overflow-y-auto border-l border-line p-4">
      <Panel {...props} />
    </aside>
  )
}

/** The folded panel: a header button with the context use that opens the panel in a popover. */
export function GaugesButton(props: GaugesPanelProps): React.JSX.Element {
  const status = useSessionStatus(props.session.id)
  const ctx = status?.contextPct ?? null
  const word = near(status, isLive(props.session))
  const text = [ctx === null ? 'Session' : `Context ${Math.round(ctx)}%`, word]
    .filter(Boolean)
    .join(' · ')
  return (
    <Popover>
      <Tip label="Session details" aria-label={`${text}, session details`}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs tabular-nums outline-none focus-ring',
              word ? 'bg-amber-soft text-amber' : 'bg-surface-3 text-fg-2'
            )}
          >
            {ctx !== null && (
              <span aria-hidden className="h-1 w-6 overflow-hidden rounded-full bg-line-2">
                <span
                  className={cn('block h-full', word ? 'bg-amber' : 'bg-fg-3')}
                  style={{ width: `${Math.min(100, ctx)}%` }}
                />
              </span>
            )}
            {text}
          </button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent
        aria-label="Session"
        align="end"
        className="max-h-(--radix-popover-content-available-height) overflow-y-auto"
      >
        <Panel {...props} />
      </PopoverContent>
    </Popover>
  )
}

/** The panel as a dialog, opened from More actions on a phone. */
export function GaugesDialog({
  onClose,
  ...props
}: GaugesPanelProps & { onClose: () => void }): React.JSX.Element {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Session details</DialogTitle>
        <Panel {...props} />
      </DialogContent>
    </Dialog>
  )
}
