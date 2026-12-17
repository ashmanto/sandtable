import { useDroppable } from '@dnd-kit/core'
import { useLayoutEffect, useRef, useState } from 'react'
import { barId } from '@/lib/lanes'
import { cn, overRing, still } from '@/lib/utils'
import { COLUMNS } from '../../../shared/columns'
import type { BoardColumn } from '../../../shared/types'
import { StatusIcon } from './StatusIcon'

type Column = { id: BoardColumn; title: string; count: number }

const OPENING: BoardColumn = 'inProgress'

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
      className={cn(
        'highlight flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-1 text-xs font-medium text-fg-3 outline-none select-none hover:text-fg-2 focus-ring aria-[current]:bg-surface-3 aria-[current]:text-fg',
        isOver && overRing
      )}
    >
      <StatusIcon column={column.id} />
      <span className="truncate">{column.title}</span>{' '}
      <span className="text-fg-3">{column.count}</span>
    </button>
  )
}

/** The board's columns on a phone: full-width pages to swipe between, under a bar of column buttons that also take drops. */
export function BoardPager({
  columns,
  children
}: {
  columns: Column[]
  children: (current: BoardColumn) => React.ReactNode
}): React.JSX.Element {
  const pager = useRef<HTMLDivElement>(null)
  const [current, setCurrent] = useState(OPENING)
  const show = (id: BoardColumn, behavior: ScrollBehavior): void => {
    const el = pager.current
    el?.scrollTo({ left: COLUMNS.findIndex((c) => c.id === id) * el.clientWidth, behavior })
  }
  useLayoutEffect(() => show(OPENING, 'instant'), [])
  return (
    <>
      <div role="group" aria-label="Columns" className="flex shrink-0 gap-1 px-3 pt-2">
        {columns.map((c) => (
          <BarButton
            key={c.id}
            column={c}
            current={c.id === current}
            onClick={() => {
              setCurrent(c.id)
              show(c.id, still() ? 'auto' : 'smooth')
            }}
          />
        ))}
      </div>
      <div
        ref={pager}
        className="flex min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto overscroll-x-contain"
        onScroll={(e) => {
          const el = e.currentTarget
          const page = columns[Math.round(el.scrollLeft / el.clientWidth)]
          if (page) setCurrent(page.id)
        }}
      >
        {children(current)}
      </div>
    </>
  )
}
