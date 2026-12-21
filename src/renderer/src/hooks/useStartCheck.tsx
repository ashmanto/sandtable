import { useEffect, useRef, useState } from 'react'
import { DialogDescription } from '@/components/ui/dialog'
import { errorMessage } from '@/lib/utils'
import { serviceOf, ticketLabel } from '../../../shared/repo'
import { APPLIED_BUT } from '../../../shared/areas'
import type { Pass } from '@/hooks/startFlow'
import type { Project, Ticket, Triage } from '../../../shared/types'
import { Problems, TriageResult } from '@/components/StartCheckDialog'
import { BoxButton, CancelButton } from '@/components/StartBox'

type Step =
  | { kind: 'checking'; quiet: boolean }
  | { kind: 'triaging' }
  | { kind: 'triaged'; triage: Triage; problems: string[] }
  | { kind: 'failed'; title: string; error: string; problems: string[] }
  | { kind: 'problems'; problems: string[] }

type StartCheckView = { title: string; body?: React.ReactNode; actions: React.ReactNode }

/** Start's check for blockers and a missing area: the step to show (null while it checks quietly) and `stop`, which drops it; hands `onPass` what the readiness and overlap checks need. */
export function useStartCheck({
  project,
  ticket,
  onPass
}: {
  project: Project
  ticket: Omit<Ticket, 'body'>
  onPass: (pass: Pass) => void
}): { view: StartCheckView | null; stop: () => void } {
  const [step, setStep] = useState<Step>({ kind: 'checking', quiet: true })
  const [applying, setApplying] = useState(false)
  const run = useRef({})
  const found = useRef<string[]>([])
  const pass = useRef<Pass>({ overlap: [], ready: false })
  const api = window.sandtable.tickets
  const n = ticketLabel(ticket)

  function check(withTriage: boolean): Promise<void> {
    const mine = (run.current = {})
    const current = (): boolean => run.current === mine
    const fail = (title: string, err: unknown): void => {
      if (current())
        setStep({ kind: 'failed', title, error: errorMessage(err), problems: found.current })
    }
    return api.checkStart(project.id, ticket.key).then(
      (result) => {
        if (!current()) return
        pass.current = { overlap: result.overlap, ready: result.ready }
        if (withTriage) found.current = result.problems
        if (withTriage && result.triage) {
          setStep({ kind: 'triaging' })
          return api.triage(project.id, ticket.key).then(
            (triage) => {
              if (current()) setStep({ kind: 'triaged', triage, problems: result.problems })
            },
            (err) => fail(`Couldn't triage ${n}`, err)
          )
        }
        if (result.problems.length > 0)
          return setStep({ kind: 'problems', problems: result.problems })
        run.current = {}
        onPass(pass.current)
      },
      (err) => fail(`Couldn't check ${n}`, err)
    )
  }

  async function apply(triage: Triage): Promise<void> {
    const mine = (run.current = {})
    setApplying(true)
    try {
      await api.applyTriage(project.id, ticket.key, triage)
      if (run.current !== mine) return
      setStep({ kind: 'checking', quiet: false })
      await check(false)
    } catch (err) {
      if (run.current !== mine) return
      setApplying(false)
      const error = errorMessage(err)
      setStep({
        kind: 'failed',
        title: error.startsWith(APPLIED_BUT) ? `Couldn't check ${n}` : "Couldn't apply the triage",
        error,
        problems: found.current
      })
    }
  }

  useEffect(() => {
    void check(true)
    return () => {
      run.current = {}
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one check per open; a board sync that refreshes ticket must not restart it
  }, [])

  const stop = (): void => {
    run.current = {}
  }
  const startAnyway = (): void => {
    stop()
    onPass(pass.current)
  }

  if (step.kind === 'checking' && step.quiet) return { view: null, stop }
  const view: Omit<StartCheckView, 'actions'> & { actions?: React.ReactNode } =
    step.kind === 'checking'
      ? { title: `Checking ${n}…` }
      : step.kind === 'triaging'
        ? {
            title: 'Asking Claude for the area and blockers…',
            body: (
              <DialogDescription>
                {n} has no <span className="font-mono">area:</span> label. Claude reads the repo but
                can&apos;t change it. It can take up to 3 minutes.
              </DialogDescription>
            )
          }
        : step.kind === 'triaged'
          ? {
              title: `Claude's triage of ${n}`,
              body: (
                <>
                  {step.problems.length > 0 && <Problems problems={step.problems} />}
                  <TriageResult triage={step.triage} source={serviceOf(project)} />
                </>
              ),
              actions: (
                <>
                  <BoxButton variant="outline" disabled={applying} onClick={startAnyway}>
                    Start anyway
                  </BoxButton>
                  <BoxButton disabled={applying} onClick={() => void apply(step.triage)}>
                    {applying ? 'Applying' : 'Apply'}
                  </BoxButton>
                </>
              )
            }
          : step.kind === 'failed'
            ? {
                title: step.title,
                body: (
                  <>
                    <p className="text-danger">{step.error}</p>
                    {step.problems.length > 0 && <Problems problems={step.problems} />}
                  </>
                ),
                actions: <BoxButton onClick={startAnyway}>Start anyway</BoxButton>
              }
            : {
                title: `Start ${n} anyway?`,
                body: <Problems problems={step.problems} />,
                actions: <BoxButton onClick={startAnyway}>Start anyway</BoxButton>
              }

  return {
    stop,
    view: {
      ...view,
      actions: (
        <>
          <CancelButton />
          {view.actions}
        </>
      )
    }
  }
}
