import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { cn, errorMessage, plural } from '@/lib/utils'
import { serviceOf, ticketLabel } from '../../../shared/repo'
import { APPLIED_BUT } from '../../../shared/areas'
import type { Project, QueuePlan } from '../../../shared/types'

type Step =
  | { kind: 'planning' }
  | { kind: 'planned'; plan: QueuePlan }
  | { kind: 'failed'; title: string; error: string }

/** Plan queue: Claude's areas and links for an Autopilot project's labeled To do tickets, in build order, written only on Apply. */
export function QueuePlanDialog({
  project,
  onClose
}: {
  project: Project
  onClose: () => void
}): React.JSX.Element {
  const [step, setStep] = useState<Step>({ kind: 'planning' })
  const [applying, setApplying] = useState(false)
  const run = useRef({})
  const api = window.sandtable.tickets
  const source = serviceOf(project)

  const plan = (): void => {
    const mine = (run.current = {})
    api.planQueue(project.id).then(
      (p) => run.current === mine && setStep({ kind: 'planned', plan: p }),
      (err) =>
        run.current === mine &&
        setStep({ kind: 'failed', title: "Couldn't plan the queue", error: errorMessage(err) })
    )
  }

  const apply = async (p: QueuePlan): Promise<void> => {
    const mine = (run.current = {})
    setApplying(true)
    try {
      await api.applyQueuePlan(project.id, p)
      if (run.current === mine) onClose()
    } catch (err) {
      if (run.current !== mine) return
      const error = errorMessage(err)
      setStep({
        kind: 'failed',
        title: error.startsWith(APPLIED_BUT)
          ? "Couldn't refresh the board"
          : "Couldn't apply the plan",
        error
      })
    } finally {
      setApplying(false)
    }
  }

  useEffect(() => {
    plan()
    return () => {
      run.current = {}
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one plan per open
  }, [])

  const close = (): void => {
    run.current = {}
    onClose()
  }
  const writes = (p: QueuePlan): boolean =>
    p.tickets.some((t) => t.addArea || t.after.some((b) => b.added))

  const view: { title: string; body: React.ReactNode; action?: React.ReactNode } =
    step.kind === 'planning'
      ? {
          title: 'Asking Claude to plan the queue…',
          body: (
            <DialogDescription>
              Claude reads the repo but can&apos;t change it. It can take up to 5 minutes.
            </DialogDescription>
          )
        }
      : step.kind === 'failed'
        ? {
            title: step.title,
            body: <p className="text-danger">{step.error}</p>,
            action: (
              <Button
                onClick={() => {
                  setStep({ kind: 'planning' })
                  plan()
                }}
              >
                Try again
              </Button>
            )
          }
        : {
            title: `Claude's plan for ${plural(step.plan.tickets.length, 'Autopilot ticket')}`,
            body: <PlanResult plan={step.plan} source={source} writes={writes(step.plan)} />,
            action: (
              <Button
                disabled={applying || !writes(step.plan)}
                onClick={() => void apply(step.plan)}
              >
                {applying ? 'Applying' : 'Apply'}
              </Button>
            )
          }

  return (
    <Dialog open onOpenChange={(open) => !open && !applying && close()}>
      <DialogContent aria-describedby={undefined}>
        <div role="status" className="flex flex-col gap-3">
          <DialogHeader>
            <DialogTitle>{view.title}</DialogTitle>
          </DialogHeader>
          {view.body}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={applying} onClick={close}>
            Cancel
          </Button>
          {view.action}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function PlanResult({
  plan,
  source,
  writes
}: {
  plan: QueuePlan
  source: string
  writes: boolean
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-3">
      <DialogDescription>
        {writes
          ? `Apply writes these to ${source}. Until then, nothing on ${source} changes.`
          : 'Nothing to apply. Every ticket already has its area and links.'}
      </DialogDescription>
      <section className="flex flex-col gap-1">
        <h3 className="text-xs font-medium text-muted-foreground">Build order</h3>
        <ol className="flex flex-col">
          {plan.tickets.map((t, i) => (
            <li
              key={t.key}
              className="grid grid-cols-[20px_1fr] gap-x-2 border-t py-2 first:border-t-0"
            >
              <span className="text-right text-fg-3 tabular-nums">{i + 1}</span>
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="text-fg-3">{ticketLabel(t)}</span>
                <span className="min-w-0 flex-1 truncate">{t.title}</span>
                <span
                  className={cn(
                    'shrink-0 rounded-sm px-1.5 font-mono text-xs',
                    t.addArea ? 'bg-added-soft text-added' : 'bg-neutral-soft text-fg-2'
                  )}
                >
                  {t.area}
                  {t.addArea && ' (new)'}
                </span>
              </span>
              {t.after.length > 0 && (
                <span className="col-start-2 text-xs text-fg-3">
                  After{' '}
                  {t.after.map((b, j) => (
                    <span key={b.key}>
                      {j > 0 && ', '}
                      <span className={b.added ? 'text-added' : undefined}>
                        {ticketLabel(b)}
                        {b.added && ' (new)'}
                      </span>
                    </span>
                  ))}
                </span>
              )}
            </li>
          ))}
        </ol>
      </section>
      {plan.newAreas.length > 0 && (
        <section className="flex flex-col gap-1">
          <h3 className="text-xs font-medium text-muted-foreground">New area labels</h3>
          <ul className="flex flex-col gap-1">
            {plan.newAreas.map((a) => (
              <li key={a.name}>{`${a.name} — ${a.description}`}</li>
            ))}
          </ul>
        </section>
      )}
      {plan.reason && <p className="text-fg-2">{plan.reason}</p>}
    </div>
  )
}
