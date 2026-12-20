import { ChevronDown } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTrigger
} from '@/components/ui/popover'
import { useRun } from '@/hooks/useRun'
import { useSessionStatus } from '@/hooks/useSessionStatus'
import { compact } from '@/lib/usage'
import { cn } from '@/lib/utils'
import { isPrepared } from '../../../shared/compact'
import {
  LIMIT_WARN,
  contextFull,
  reached,
  resetsText,
  unexpired
} from '../../../shared/sessionStatus'
import {
  EFFORTS,
  MODELS,
  effortLabel,
  modelLabel,
  permissionModeLabel,
  type ConversationEntry,
  type Effort,
  type Model,
  type SessionRecord
} from '../../../shared/types'
import { pill } from './ModelChoice'
import { Tip } from './Tip'

const chip = cn(pill, 'h-6 gap-1 tabular-nums')

/** The composer's model and effort chip with its menu, then the context and 5-hour chips once Claude Code reports them. */
export function SessionChips({
  session,
  permissionMode,
  phone
}: {
  session: SessionRecord
  permissionMode: string | null
  phone: boolean
}): React.JSX.Element {
  const status = useSessionStatus(session.id)
  const { error, pending, run, clear } = useRun()
  const name = status?.model ?? modelLabel(session.model)
  const reported = status?.effort ?? session.effort
  const effortWord = reported && effortLabel(reported as Effort)
  const model = session.model ?? MODELS.find((m) => status?.model?.startsWith(modelLabel(m)))
  const effort = session.effort ?? EFFORTS.find((e) => e === status?.effort)
  const why = session.asking
    ? 'Answer Claude first.'
    : session.state === 'running'
      ? 'Change these after Claude stops working.'
      : null
  const footer = why ?? (permissionMode && `Permissions: ${permissionModeLabel(permissionMode)}`)
  const pick = (choice: { model?: Model; effort?: Effort }): void =>
    void run(() => window.sandtable.sessions.setModel(session.id, choice))
  const ctx = status?.contextPct ?? null
  const five = status?.fiveHour ?? null
  const week = status?.sevenDay ?? null
  return (
    <>
      <DropdownMenu onOpenChange={(open) => open && clear()}>
        <DropdownMenuTrigger
          aria-label={`${[name, effortWord && `${effortWord} effort`].filter(Boolean).join(', ')}. Change model or effort`}
          className={chip}
        >
          {name}
          {effortWord && !phone && (
            <>
              <span aria-hidden>·</span>
              {effortWord}
            </>
          )}
          <ChevronDown aria-hidden className="size-3" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56">
          <DropdownMenuLabel className="pl-8 text-xs text-fg-3">
            Model for this session
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={model ?? ''}
            onValueChange={(v) => v !== model && pick({ model: v as Model })}
          >
            {MODELS.map((m) => (
              <DropdownMenuRadioItem key={m} value={m} disabled={!!why || pending}>
                {modelLabel(m)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="pl-8 text-xs text-fg-3">Effort</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={effort ?? ''}
            onValueChange={(v) => v !== effort && pick({ effort: v as Effort })}
          >
            {EFFORTS.map((e) => (
              <DropdownMenuRadioItem key={e} value={e} disabled={!!why || pending}>
                {effortLabel(e)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          {footer && (
            <>
              <DropdownMenuSeparator />
              <p className="px-2 py-1.5 text-xs text-fg-3">{footer}</p>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {ctx !== null && (
        <Gauge
          label="Context window"
          pct={ctx}
          warning={contextFull(ctx) ? 'nearly full' : null}
          ring
          tip={
            status?.contextSize
              ? `${compact(status.contextUsed ?? (status.contextSize * ctx) / 100)} of ${compact(status.contextSize)}`
              : null
          }
        />
      )}
      {unexpired(five) && (
        <Gauge
          label="5-hour limit"
          short="5h"
          pct={five.pct}
          warning={
            reached(five.pct, LIMIT_WARN)
              ? 'near limit'
              : unexpired(week) && reached(week.pct, LIMIT_WARN)
                ? '7-day near limit'
                : null
          }
          said
          tip={[
            resetsText(five.resetsAt, new Date()),
            unexpired(week) && `7-day limit ${Math.round(week.pct)}%`
          ]
            .filter(Boolean)
            .join('\n')}
        />
      )}
      {error && (
        <p role="alert" className="min-w-0 text-xs text-danger">
          {error}
        </p>
      )}
    </>
  )
}

function Gauge({
  label,
  short,
  pct,
  warning,
  said,
  tip,
  ring
}: {
  label: string
  short?: string
  pct: number
  warning: string | null
  said?: boolean
  tip: string | null
  ring?: boolean
}): React.JSX.Element {
  const n = Math.round(pct)
  const lines = [`${label} ${n}%`, tip].filter(Boolean).join('\n')
  return (
    <Popover>
      <Tip label={lines} aria-label={`${label} ${n}% used${warning ? `, ${warning}` : ''}`}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              chip,
              warning && 'bg-amber-soft text-amber hover:bg-amber-soft hover:text-amber'
            )}
          >
            {ring && (
              <span
                aria-hidden
                className="size-3 shrink-0 rounded-full"
                style={{
                  background: `conic-gradient(currentColor ${Math.min(100, n)}%, var(--line-2) 0)`
                }}
              />
            )}
            {short && <span>{short}</span>}
            {n}%
            {said && warning && (
              <>
                <span aria-hidden>·</span>
                {warning}
              </>
            )}
          </button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent
        aria-label={label}
        align="start"
        className="w-auto px-3 py-2 text-xs whitespace-pre-line"
      >
        <PopoverDescription>{lines}</PopoverDescription>
      </PopoverContent>
    </Popover>
  )
}

type Step = 'prepare' | 'compact'

function Compact({
  session,
  entries
}: {
  session: SessionRecord
  entries: ConversationEntry[]
}): React.JSX.Element {
  const { error, pending, run } = useRun()
  const [sent, setSent] = useState<{ at: number; step: Step } | null>(null)
  const latched = sent && !entries.slice(sent.at).some((e) => e.kind !== 'user')
  const step = latched ? sent.step : isPrepared(entries) ? 'compact' : 'prepare'
  const why = session.asking
    ? 'After you answer Claude'
    : session.state === 'running'
      ? 'After Claude stops working'
      : latched
        ? step === 'compact'
          ? 'Compacting…'
          : 'Sent'
        : null
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={!!why || pending}
          onClick={() =>
            void run(() => window.sandtable.sessions.compact(session.id, step)).then(
              (ok) => ok && setSent({ at: entries.length, step })
            )
          }
        >
          {step === 'compact' ? 'Compact' : 'Prepare to compact'}
        </Button>
        {why && <span className="text-fg-3">{why}</span>}
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </div>
  )
}

/** "Context nearly full." with Prepare to compact or Compact, from 80% context. */
export function CompactLine({
  session,
  entries
}: {
  session: SessionRecord
  entries: ConversationEntry[]
}): React.JSX.Element | null {
  const ctx = useSessionStatus(session.id)?.contextPct ?? null
  if (ctx === null || !contextFull(ctx)) return null
  return (
    <div className="mb-1.5 flex items-start gap-2 px-1 text-xs">
      <span className="flex h-6 items-center text-amber">Context nearly full.</span>
      <Compact session={session} entries={entries} />
    </div>
  )
}
