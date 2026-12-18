import { useDroppable } from '@dnd-kit/core'
import { SquareTerminal } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { barId } from '@/lib/lanes'
import { cn, overRing, still } from '@/lib/utils'
import { COLUMNS } from '../../../shared/columns'
import type { BoardColumn } from '../../../shared/types'
import { StatusIcon } from './StatusIcon'
import { NeedsYouCount } from './ViewHeader'

type Column = { id: BoardColumn; title: string; count: number }
type Page = BoardColumn | 'sessions'
/** The Sessions page before the columns: its session count, how many need you, and its content. */
export type Lead = { count: number; needsYou: number; page: React.ReactNode }

const OPENING: Page = 'inProgress'
const pageOf = (id: Page): number =>
  id === 'sessions' ? 0 : COLUMNS.findIndex((c) => c.id === id) + 1

const tab =
  'highlight flex h-11 min-w-0 items-center justify-center gap-1.5 rounded-md px-1 text-xs font-medium text-fg-3 outline-none select-none hover:text-fg-2 focus-ring aria-[current]:bg-surface-3 aria-[current]:text-fg'

function BarButton({
  column,
  current,
  onClick
}: {
  column: Column
  current: boolean
  onClick: () => void
}): React.JSX.Element {
  const { setNodeRef, isOver } = useDroppable({ id: barId(column.id) })
  return (
    <button
      ref={setNodeRef}
      type="button"
      aria-current={current || undefined}
      onClick={onClick}
      className={cn(tab, 'flex-1', isOver && overRing)}
    >
      <StatusIcon column={column.id} />
      <span className="truncate">{column.title}</span>{' '}
      <span className="text-fg-3">{column.count}</span>
    </button>
  )
}

/** The board's columns on a phone: full-width pages to swipe between, under a bar of column buttons that also take drops, after the `lead` Sessions page. */
export function BoardPager({
  columns,
  lead,
  children
}: {
  columns: Column[]
  lead: Lead
  children: (current: Page) => React.ReactNode
}): React.JSX.Element {
  const pager = useRef<HTMLDivElement>(null)
  const [current, setCurrent] = useState(OPENING)
  const pages: Page[] = ['sessions', ...columns.map((c) => c.id)]
  const show = (id: Page, behavior: ScrollBehavior): void => {
    const el = pager.current
    el?.scrollTo({ left: pageOf(id) * el.clientWidth, behavior })
  }
  const go = (id: Page): void => {
    setCurrent(id)
    show(id, still() ? 'auto' : 'smooth')
  }
  useLayoutEffect(() => show(OPENING, 'instant'), [])
  return (
    <>
      <div role="group" aria-label="Pages" className="flex shrink-0 gap-1 px-3 pt-2">
        <button
          type="button"
          aria-current={current === 'sessions' || undefined}
          onClick={() => go('sessions')}
          className={cn(tab, 'shrink-0 px-2.5')}
        >
          <SquareTerminal className="size-3.5" />
          <span className="sr-only">Sessions</span> <span className="text-fg-3">{lead.count}</span>
          {lead.needsYou > 0 && (
            <>
              {' '}
              <NeedsYouCount count={lead.needsYou} bare />
            </>
          )}
        </button>
        {columns.map((c) => (
          <BarButton key={c.id} column={c} current={c.id === current} onClick={() => go(c.id)} />
        ))}
      </div>
      <div
        ref={pager}
        className="flex min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto overscroll-x-contain"
        onScroll={(e) => {
          const el = e.currentTarget
          const page = pages[Math.round(el.scrollLeft / el.clientWidth)]
          if (page) setCurrent(page)
        }}
      >
        <div className="flex w-full shrink-0 snap-start snap-always flex-col overflow-y-auto pt-2">
          {lead.page}
        </div>
        {children(current)}
      </div>
    </>
  )
}
