import { ChevronRight, SquareTerminal } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { RELEASE_FOLLOW } from '@/hooks/useFollowEnd'
import { stepText } from '@/lib/activity'
import { noteLine, type Reply, type WorkEntry, workSummary } from '@/lib/replies'
import { cn, plural } from '@/lib/utils'
import type { ConversationEntry } from '../../../shared/types'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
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
        className={cn(
          'highlight flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-surface-3',
          entry.error && 'bg-danger-soft'
        )}
        onClick={() => setOpen((o) => !o)}
      >
        <Chevron open={open} />
        <span aria-hidden className={cn('mx-[3px] shrink-0', looks[kindOf(entry)])} />
        <span
          className={cn('min-w-14 shrink-0 font-mono', entry.error ? 'text-danger' : 'text-fg-3')}
        >
          {entry.name}
        </span>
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

const kinds: Record<string, string> = {
  Read: 'read',
  Edit: 'edit',
  Write: 'edit',
  MultiEdit: 'edit',
  NotebookEdit: 'edit',
  Grep: 'search',
  Glob: 'search',
  Bash: 'run'
}

const call = 'h-3 w-[5px] rounded-[2px]'
const looks: Record<string, string> = {
  read: `${call} bg-accent-bright`,
  edit: `${call} bg-added`,
  search: `${call} bg-fg-3`,
  run: `${call} bg-fg-4`,
  other: `${call} bg-line-2`,
  failed: 'h-4 w-[5px] rounded-[2px] bg-danger',
  note: 'h-4 w-0.5 rounded-[1px] bg-fg-2'
}

const kindOf = (entry: WorkEntry): string =>
  entry.kind === 'assistant'
    ? 'note'
    : entry.error
      ? 'failed'
      : Object.hasOwn(kinds, entry.name)
        ? kinds[entry.name]
        : 'other'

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
  const [jump, setJump] = useState<{ to: number } | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const [first, setFirst] = useState(reply.work.length)
  if (!working && first !== reply.work.length) setFirst(reply.work.length)
  const id = useId()
  const tools = reply.work.flatMap(({ entry }) => (entry.kind === 'tool' ? [entry] : []))
  const failed = tools.filter((t) => t.error).length
  const notes = reply.work.flatMap(({ entry }) => (entry.kind === 'assistant' ? [entry] : []))
  const last = reply.work[reply.work.length - 1].entry
  const summary = workSummary(tools)
  useEffect(() => {
    const el = jump && root.current?.querySelector(`[data-entry="${jump.to}"] > :first-child`)
    if (!(el instanceof HTMLElement)) return
    el.dispatchEvent(new Event(RELEASE_FOLLOW, { bubbles: true }))
    el.classList.remove('jump-flash')
    void el.offsetWidth
    el.classList.add('jump-flash')
    el.addEventListener('animationend', () => el.classList.remove('jump-flash'), { once: true })
    const frame = requestAnimationFrame(() => el.scrollIntoView({ block: 'center' }))
    return () => cancelAnimationFrame(frame)
  }, [jump])
  return (
    <div ref={root} className="overflow-hidden rounded-sm bg-surface-2 text-xs ring-1 ring-line">
      <button
        aria-expanded={open}
        aria-label={failed > 0 ? `${summary}, ${failed} failed` : summary}
        aria-describedby={!open && notes.length ? `${id}-notes` : undefined}
        className="highlight flex w-full flex-col text-left hover:bg-surface-3"
        onClick={(e) => {
          const mark = (e.target as Element).closest('[data-jump]')
          if (!mark) return setOpen((o) => !o)
          setOpen(true)
          setJump({ to: Number(mark.getAttribute('data-jump')) })
        }}
      >
        <span className="flex min-h-8 w-full items-center gap-2 px-2.5 text-fg-2">
          <span aria-hidden className="grid size-3.5 shrink-0 place-items-center text-fg-3">
            {working ? <Spinner /> : <SquareTerminal className="size-3.5" />}
          </span>
          <span
            aria-hidden
            data-strip
            className="flex h-4 min-w-0 flex-1 justify-end overflow-hidden"
          >
            <span className="mr-auto flex shrink-0 items-end gap-0.5 [&:has(>:hover)>:not(:hover)]:opacity-35">
              {reply.work.map(({ at, entry }, i) => {
                const kind = kindOf(entry)
                const fresh = working && i >= first
                const running =
                  working &&
                  i === reply.work.length - 1 &&
                  entry.kind === 'tool' &&
                  entry.output === null
                return (
                  <Tooltip key={at} disableHoverableContent>
                    <TooltipTrigger asChild>
                      <span
                        data-mark={kind}
                        data-jump={i}
                        className={cn(
                          'origin-bottom transition-opacity duration-100 ease-out motion-reduce:transition-none',
                          looks[kind],
                          running ? (fresh ? 'mark-live' : 'soft-pulse') : fresh && 'mark-in'
                        )}
                      />
                    </TooltipTrigger>
                    <TooltipContent>
                      {entry.kind === 'tool'
                        ? `${entry.name}: ${entry.summary}${entry.error ? ' (failed)' : ''}`
                        : `Message: ${noteLine(entry.text)}`}
                    </TooltipContent>
                  </Tooltip>
                )
              })}
            </span>
          </span>
          {failed > 0 && (
            <span data-find-skip className="shrink-0 text-danger">
              {failed} failed
            </span>
          )}
          <span data-find-skip className="shrink-0 text-fg-3 tabular-nums">
            {plural(tools.length, 'call')}
          </span>
          <Chevron open={open} />
        </span>
        <span className="-mt-1 flex w-full flex-col pr-2.5 pb-1.5 pl-8 text-fg-3">
          <span data-find-skip className="truncate">
            {working && last.kind === 'tool'
              ? stepText({ tool: last.name, target: last.summary, at: null })
              : summary}
          </span>
          {!open && notes.length > 0 && (
            <span
              id={`${id}-notes`}
              data-find-skip
              className="mt-1 flex flex-col gap-0.5 text-[12px] leading-[18px]"
            >
              {notes.length > 3 && (
                <span className="pl-2.5 text-[11px] text-fg-4">
                  {plural(notes.length - 3, 'earlier message')}
                </span>
              )}
              {notes.slice(-3).map((n, i, shown) => {
                const newest = i === shown.length - 1
                return (
                  <span key={notes.length - shown.length + i} className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className={cn(
                        'h-3 w-0.5 shrink-0 rounded-[1px]',
                        newest ? 'bg-fg-2' : 'bg-fg-3'
                      )}
                    />
                    <span className={cn('truncate', newest ? 'text-fg-2' : 'text-fg-3')}>
                      {noteLine(n.text)}
                    </span>
                  </span>
                )
              })}
            </span>
          )}
        </span>
      </button>
      {(open || reveal) && (
        <div
          data-fold
          hidden={!open}
          className="animate-in border-t border-line duration-200 ease-(--ease-out-cubic) fade-in slide-in-from-top-1.5 motion-reduce:animate-none"
        >
          {reply.work.map(({ at, entry }, i) => (
            <div key={at} data-entry={i} className="border-t border-line first:border-t-0">
              {entry.kind === 'tool' ? (
                <ToolRow entry={entry} reveal={reveals[i] ?? false} />
              ) : (
                <div className="flex gap-3 bg-surface py-2.5 pr-2.5 pl-[13px] text-sm text-fg">
                  <span aria-hidden className={cn(looks.note, 'h-auto shrink-0 self-stretch')} />
                  <Md copy className="readable min-w-0 flex-1">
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
