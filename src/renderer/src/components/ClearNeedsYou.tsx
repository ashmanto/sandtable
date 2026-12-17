import { ChevronsUp, CirclePause, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { Tip } from './Tip'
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

const nudgeOf = (s: SessionRecord): Nudge | null =>
  s.capped ? raise : s.state === 'needsYou' || s.state === 'apiError' ? clear : null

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

/** Moves a Needs you or API error session to Idle; renders nothing in any other state or while capped, where RaiseCap takes its place. */
export const ClearNeedsYou = (props: Props): React.JSX.Element | null =>
  nudgeOf(props.session) === clear ? <SessionAction {...props} nudge={clear} /> : null

/** Lets a session stopped at its token cap run on; renders nothing unless it's capped. */
export const RaiseCap = (props: Props): React.JSX.Element | null =>
  props.session.capped ? <SessionAction {...props} nudge={raise} /> : null

/** Raise cap or Clear Needs you as a More actions item, whichever the session offers. */
export function NudgeItem({
  session,
  run
}: Pick<Props, 'session' | 'run'>): React.JSX.Element | null {
  const nudge = nudgeOf(session)
  return (
    nudge && (
      <DropdownMenuItem onSelect={() => void run(() => nudge.action(session.id))}>
        {nudge.label}
      </DropdownMenuItem>
    )
  )
}
