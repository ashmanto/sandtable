import { BellRing, ChevronDown, ChevronsUp, CirclePause, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn, noDrag, stop } from '@/lib/utils'
import { Tip } from './Tip'
import { isSnoozed } from '../../../shared/sessions'
import { dayClock } from '../../../shared/sessionStatus'
import { snoozeTimes } from '../../../shared/snooze'
import type { SessionRecord } from '../../../shared/types'

type Props = {
  session: SessionRecord
  run: (action: () => Promise<void>) => unknown
  disabled?: boolean
  icon?: boolean
  className?: string
}

type Nudge = { label: string; Icon: LucideIcon; action: (id: string) => Promise<void> }

const clear: Nudge = {
  label: 'Clear Needs you',
  Icon: CirclePause,
  action: (id) => window.sandtable.sessions.clearNeedsYou(id)
}

const raise: Nudge = {
  label: 'Raise cap',
  Icon: ChevronsUp,
  action: (id) => window.sandtable.sessions.raiseCap(id)
}

const endSnooze: Nudge = {
  label: 'End snooze',
  Icon: BellRing,
  action: (id) => window.sandtable.sessions.snooze(id, null)
}

const nudgeOf = (s: SessionRecord): Nudge | null =>
  s.capped
    ? raise
    : isSnoozed(s)
      ? endSnooze
      : s.state === 'needsYou' || s.state === 'apiError'
        ? clear
        : null

function SessionAction({
  session,
  run,
  disabled,
  icon,
  className,
  nudge: { label, Icon, action }
}: Props & { nudge: Nudge }): React.JSX.Element {
  const button = (
    <Button
      variant={icon ? 'ghost' : 'outline'}
      size={icon ? 'icon-xs' : 'xs'}
      className={cn('h-5', className)}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation()
        void run(() => action(session.id))
      }}
    >
      {icon ? <Icon className="size-3.5" /> : label}
    </Button>
  )
  return icon ? (
    <Tip label={session.name ? `${label} for ${session.name}` : label}>{button}</Tip>
  ) : (
    button
  )
}

function SnoozeItems({ session, run }: Pick<Props, 'session' | 'run'>): React.JSX.Element {
  const now = new Date()
  return (
    <DropdownMenuGroup aria-label="Snooze until">
      <DropdownMenuLabel className="text-xs text-fg-3">Snooze until</DropdownMenuLabel>
      {snoozeTimes(now).map(({ label, at }) => (
        <DropdownMenuItem
          key={label}
          onSelect={() =>
            void run(() => window.sandtable.sessions.snooze(session.id, at.toISOString()))
          }
        >
          {label}
          <span className="ml-auto pl-5 text-fg-3">{dayClock(at, now)}</span>
        </DropdownMenuItem>
      ))}
    </DropdownMenuGroup>
  )
}

function ClearOrSnooze(props: Props): React.JSX.Element {
  const { session, run, disabled, icon, className } = props
  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild onClick={stop}>
        <Tip label={icon ? ['Clear or snooze', session.name].filter(Boolean).join(' ') : 'Snooze'}>
          <Button
            variant={icon ? 'ghost' : 'outline'}
            size="icon-xs"
            className={cn(
              'h-5',
              !icon && 'relative w-5 rounded-l-none border-l-0 focus-visible:z-10',
              className
            )}
            disabled={disabled}
          >
            {icon ? <CirclePause className="size-3.5" /> : <ChevronDown />}
          </Button>
        </Tip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" onClick={stop} onKeyDown={stop} {...noDrag}>
        {icon && (
          <>
            <DropdownMenuItem onSelect={() => void run(() => clear.action(session.id))}>
              {clear.label}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <SnoozeItems session={session} run={run} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
  return icon ? (
    menu
  ) : (
    <span className="inline-flex shrink-0">
      <SessionAction
        {...props}
        nudge={clear}
        className={cn('relative rounded-r-none focus-visible:z-10', className)}
      />
      {menu}
    </span>
  )
}

/** Moves a Needs you or API error session to Idle, for good or until a time, or ends its snooze; renders nothing in any other state or while capped, where RaiseCap takes its place. */
export function ClearNeedsYou(props: Props): React.JSX.Element | null {
  const nudge = nudgeOf(props.session)
  if (nudge === clear) return <ClearOrSnooze {...props} />
  return nudge === endSnooze ? <SessionAction {...props} nudge={endSnooze} /> : null
}

/** Lets a session stopped at its token cap run on; renders nothing unless it's capped. */
export const RaiseCap = (props: Props): React.JSX.Element | null =>
  props.session.capped ? <SessionAction {...props} nudge={raise} /> : null

/** Raise cap, End snooze, or Clear Needs you with the snooze times as More actions items, whichever the session offers. */
export function NudgeItem({
  session,
  run
}: Pick<Props, 'session' | 'run'>): React.JSX.Element | null {
  const nudge = nudgeOf(session)
  return (
    nudge && (
      <>
        <DropdownMenuItem onSelect={() => void run(() => nudge.action(session.id))}>
          {nudge.label}
        </DropdownMenuItem>
        {nudge === clear && (
          <>
            <SnoozeItems session={session} run={run} />
            <DropdownMenuSeparator />
          </>
        )}
      </>
    )
  )
}
