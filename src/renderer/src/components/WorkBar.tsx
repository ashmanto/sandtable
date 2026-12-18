import { ChevronRight, SquareTerminal } from 'lucide-react'
import { useId, useState } from 'react'
import { noteLine, type Reply, workSummary } from '@/lib/replies'
import { cn } from '@/lib/utils'
import type { ConversationEntry } from '../../../shared/types'
import { Spinner } from './StepFlow'
import { Md } from './TabContent'

type Tool = Extract<ConversationEntry, { kind: 'tool' }>

const linked = (text: string): React.ReactNode[] =>
  text.split(/(https?:\/\/\S+)/).map((part, i) =>
    i % 2 ? (
      <a
        key={i}
        href={part}
        title={part}
        target="_blank"
        rel="noreferrer"
        className="text-accent-bright underline underline-offset-2"
      >
        {part}
      </a>
    ) : (
      part
    )
  )

/** Monospace text that wraps, with its URLs linked. */
export const Pre = ({
  children,
  className
}: {
  children: string
  className?: string
}): React.JSX.Element => (
  <pre
    className={cn(
      'rounded-sm bg-surface-3 px-3 py-2 font-mono text-xs break-words whitespace-pre-wrap',
      className
    )}
  >
    {linked(children)}
  </pre>
)

const Chevron = ({ open }: { open: boolean }): React.JSX.Element => (
  <ChevronRight
    aria-hidden
    className={cn(
      'size-3.5 shrink-0 text-fg-3 transition-transform duration-150 ease-(--ease-out-quart) motion-reduce:transition-none',
      open && 'rotate-90'
    )}
  />
)

function ToolRow({ entry, reveal }: { entry: Tool; reveal: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        aria-expanded={open}
        className="highlight flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-surface-3"
        onClick={() => setOpen((o) => !o)}
      >
        <Chevron open={open} />
        <span className="font-mono">{entry.name}</span>
        <span className="min-w-0 flex-1 truncate text-fg-2">{entry.summary}</span>
        {entry.error && <span className="text-danger">Error</span>}
      </button>
      {(open || reveal) && (
        <div data-fold hidden={!open} className="flex flex-col gap-1 pr-2.5 pb-2.5 pl-8">
          <p data-find-skip className="text-fg-3">
            Input
          </p>
          <Pre className="bg-surface">{entry.input}</Pre>
          <p data-find-skip className="text-fg-3">
            Output
          </p>
          {!entry.output ? (
            <p data-find-skip className="text-fg-2">
              No output
            </p>
          ) : (
            <Pre className="bg-surface">{entry.output}</Pre>
          )}
        </div>
      )}
    </>
  )
}

/** A reply's notes and tool calls as one bar that sums them up and opens to each in order. */
export function WorkBar({
  reply,
  working,
  reveal,
  reveals
}: {
  reply: Reply
  working: boolean
  reveal: boolean
  reveals: boolean[]
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const id = useId()
  const tools = reply.work.flatMap(({ entry }) => (entry.kind === 'tool' ? [entry] : []))
  const failed = tools.filter((t) => t.error).length
  const notes = reply.work.flatMap(({ entry }) => (entry.kind === 'assistant' ? [entry] : []))
  return (
    <div className="overflow-hidden rounded-sm bg-surface-2 text-xs ring-1 ring-line">
      <button
        aria-expanded={open}
        aria-labelledby={`${id}-head`}
        aria-describedby={!open && notes.length ? `${id}-notes` : undefined}
        className="highlight flex w-full flex-col text-left hover:bg-surface-3"
        onClick={() => setOpen((o) => !o)}
      >
        <span id={`${id}-head`} className="flex min-h-8 w-full items-center gap-2 px-2.5 text-fg-2">
          <span aria-hidden className="grid size-3.5 shrink-0 place-items-center text-fg-3">
            {working ? <Spinner /> : <SquareTerminal className="size-3.5" />}
          </span>
          <span data-find-skip className="min-w-0 flex-[0_1_auto] truncate">
            {workSummary(tools)}
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {failed > 0 && (
              <span data-find-skip className="text-danger">
                {failed} failed
              </span>
            )}
            <Chevron open={open} />
          </span>
        </span>
        {!open && notes.length > 0 && (
          <span
            id={`${id}-notes`}
            data-find-skip
            className="-mt-1 flex w-full flex-col pr-2.5 pb-1.5 pl-8 text-[12px] leading-5 text-fg-3"
          >
            {notes.map((n, i) => (
              <span key={i} className="truncate">
                {noteLine(n.text)}
              </span>
            ))}
          </span>
        )}
      </button>
      {(open || reveal) && (
        <div data-fold hidden={!open} className="border-t border-line">
          {reply.work.map(({ at, entry }, i) => (
            <div key={at} className="border-t border-line first:border-t-0">
              {entry.kind === 'tool' ? (
                <ToolRow entry={entry} reveal={reveals[i] ?? false} />
              ) : (
                <div className="py-2 pr-2.5 pl-8 text-sm text-fg-2">
                  <Md copy className="readable">
                    {entry.text}
                  </Md>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
