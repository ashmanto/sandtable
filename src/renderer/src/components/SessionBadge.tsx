import { useEffect, useReducer } from 'react'
import { countLabel, stateLook, stateWords, type CardState, type Counted } from '@/lib/card'
import { cn } from '@/lib/utils'
import type { SessionStop, Snooze, Stall } from '../../../shared/types'

export type { CardState }

const chipClass = 'inline-flex w-fit shrink-0 items-center gap-1.5 text-xs whitespace-nowrap'

const wordClass = (state: CardState): string =>
  state === 'needsYou' ? 'font-medium text-fg' : 'font-normal text-fg-2'

function StateDot({
  state,
  className
}: {
  state: CardState
  className?: string
}): React.JSX.Element {
  return (
    <span
      aria-hidden
      data-slot="state-dot"
      className={cn(
        'mx-0.5 size-2 shrink-0 rounded-full',
        stateLook[state].color || 'inset-ring-[1.5px] inset-ring-fg-3',
        state === 'reviewing' && 'soft-pulse',
        className
      )}
    />
  )
}

function StateDisc({
  state,
  className
}: {
  state: CardState
  className?: string
}): React.JSX.Element {
  const { icon: Icon, color } = stateLook[state]
  return (
    <span
      aria-hidden
      data-slot="state-disc"
      className={cn(
        'grid size-4 shrink-0 place-items-center rounded-full',
        color ? ['state-glyph text-surface', color] : 'text-fg-3',
        className
      )}
    >
      {color ? <Icon className="size-[11px]" strokeWidth={2.6} /> : <Icon className="size-4" />}
    </span>
  )
}

/** A state as a dot in its color and its name in words; `short`, for sidebar rows, shows Done, session open as Done and Snoozed without its end and swaps the dot and words for a disc in a narrow sidebar, `stop` adds a limit's reset time and the failure as a tooltip, and `snooze` adds when it ends. */
export function SessionBadge({
  state,
  stop,
  stall,
  snooze,
  short = false
}: {
  state: CardState
  stop?: SessionStop
  stall?: Stall
  snooze?: Snooze
  short?: boolean
}): React.JSX.Element {
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const resetsAt = state === 'limitReached' ? stop?.resetsAt : undefined
  useEffect(() => {
    const wait = resetsAt === undefined ? 0 : resetsAt - Date.now()
    if (wait <= 0) return
    const timer = setTimeout(rerender, wait)
    return () => clearTimeout(timer)
  }, [resetsAt])
  const since = state === 'stalled' ? stall?.since : undefined
  useEffect(() => {
    if (since === undefined) return
    const timer = setInterval(rerender, 60_000)
    return () => clearInterval(timer)
  }, [since])
  const label = stateWords(state, { stop, stall, snooze })
  const words =
    short && state === 'doneOpen' ? (
      <>
        Done<span className="sr-only">, session open</span>
      </>
    ) : short && state === 'snoozed' ? (
      <>
        Snoozed <span className="sr-only">{label.slice('Snoozed '.length)}</span>
      </>
    ) : (
      label
    )
  return (
    <span
      className={cn(chipClass, wordClass(state))}
      title={
        (state === 'limitReached' || state === 'apiError') && stop?.message
          ? stop.message
          : undefined
      }
    >
      <StateDot state={state} className={short ? '@max-[264px]/sidebar:hidden' : undefined} />
      {short && <StateDisc state={state} className="hidden @max-[264px]/sidebar:grid" />}
      <span className={short ? '@max-[264px]/sidebar:sr-only' : undefined}>
        {words}
        {state === 'apiError' && stop?.message && <span className="sr-only">: {stop.message}</span>}
      </span>
    </span>
  )
}

/** A state's session count: as a dot and words with `words`, or as a disc and the number, labeled in words: "2 running". */
export function SessionCount({
  state,
  count,
  words = false,
  className,
  ...props
}: React.ComponentProps<'span'> & {
  state: Counted
  count: number
  words?: boolean
}): React.JSX.Element {
  const label = countLabel[state](count)
  return words ? (
    <span className={cn(chipClass, wordClass(state), className)}>
      <StateDot state={state} />
      <span>{label}</span>
    </span>
  ) : (
    <span
      title={label}
      {...props}
      role="img"
      aria-label={label}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full bg-neutral-soft py-0.5 pr-1.5 pl-0.5 text-xs text-fg-2',
        className
      )}
    >
      <StateDisc state={state} />
      {count}
    </span>
  )
}
