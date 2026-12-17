import { useEffect, useReducer } from 'react'
import { Badge } from '@/components/ui/badge'
import { countLabel, stateLook, stateWords, type CardState, type Counted } from '@/lib/card'
import { cn } from '@/lib/utils'
import type { SessionStop, Stall } from '../../../shared/types'

export type { CardState }

/** A state as a colored chip with its icon and its name in words; `short` shows Done, session open as Done, `stop` adds a limit's reset time and the failure as a tooltip, and `labelClassName` styles the words. */
export function SessionBadge({
  state,
  stop,
  stall,
  short = false,
  labelClassName
}: {
  state: CardState
  stop?: SessionStop
  stall?: Stall
  short?: boolean
  labelClassName?: string
}): React.JSX.Element {
  const { icon: Icon, className } = stateLook[state]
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
  const label = stateWords(state, stop, stall)
  const words =
    short && state === 'doneOpen' ? (
      <>
        Done<span className="sr-only">, session open</span>
      </>
    ) : (
      label
    )
  return (
    <Badge
      className={className}
      title={
        (state === 'limitReached' || state === 'apiError') && stop?.message
          ? stop.message
          : undefined
      }
    >
      <Icon aria-hidden />
      {labelClassName ? <span className={labelClassName}>{words}</span> : words}
      {state === 'apiError' && stop?.message && <span className="sr-only">: {stop.message}</span>}
    </Badge>
  )
}

/** A state's session count in words, after its icon with `icon`, or as its icon and the number labeled in words: "2 running". */
export function SessionCount({
  state,
  count,
  words = false,
  icon = false,
  className,
  ...props
}: React.ComponentProps<'span'> & {
  state: Counted
  count: number
  words?: boolean
  icon?: boolean
}): React.JSX.Element {
  const label = countLabel[state](count)
  const { icon: Icon, className: colors } = stateLook[state]
  const chip = cn('inline-flex shrink-0 items-center rounded-full text-xs', colors, className)
  return words ? (
    <span className={cn(chip, 'px-2', icon && 'gap-1')}>
      {icon && <Icon aria-hidden className="size-3" />}
      {label}
    </span>
  ) : (
    <span
      title={label}
      {...props}
      role="img"
      aria-label={label}
      className={cn(chip, 'gap-0.5 px-1.5')}
    >
      <Icon aria-hidden className="size-3" />
      {count}
    </span>
  )
}
