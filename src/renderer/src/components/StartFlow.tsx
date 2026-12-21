import { useState } from 'react'
import { flushSync } from 'react-dom'
import { BookMarked } from 'lucide-react'
import { sameRepo, ticketLabel } from '../../../shared/repo'
import { previousExtras } from '../../../shared/sessions'
import type { Pass } from '@/hooks/startFlow'
import { useStartCheck } from '@/hooks/useStartCheck'
import type { Project, ProjectRepo, SessionRecord, Ticket } from '../../../shared/types'
import { StartBox, StartButtons } from './StartBox'
import { ChoiceChip, FixedRepo, ReposChip } from './StartChips'

type Props = {
  project: Project
  ticket: Omit<Ticket, 'body'>
  mainRepo?: ProjectRepo
  session?: SessionRecord
  onStart: (extraRepos: string[], mainRepo: string | undefined, pass: Pass) => void
  onClose: () => void
}

/** Start's check, then, in the same box, the repo chips when the ticket has no repo or the project has more than one; hands the choice to `onStart`. */
export function StartFlow({
  project,
  ticket,
  mainRepo,
  session,
  onStart,
  onClose: close
}: Props): React.JSX.Element | null {
  const [opener] = useState(() => document.activeElement)
  const onClose = (): void => {
    flushSync(close)
    if (opener instanceof HTMLElement) opener.focus()
  }
  const [picking, setPicking] = useState<Pass | null>(null)
  const { repos } = project
  const [chosen, setChosen] = useState('')
  const main = mainRepo?.github ?? chosen
  const [picked, setPicked] = useState<string[]>(() => previousExtras(repos, session, undefined))
  const others = repos.filter((r) => !sameRepo(r.github, main))

  const { view: check, stop } = useStartCheck({
    project,
    ticket,
    onPass: (pass) => {
      if (repos.length > 1 || !mainRepo) return setPicking(pass)
      onClose()
      onStart([], undefined, pass)
    }
  })

  if (!picking)
    return (
      check && (
        <StartBox title={check.title} onClose={onClose} onClosing={stop} footer={check.actions}>
          <div role="status" className="flex flex-col gap-3">
            <span className="sr-only">{check.title}</span>
            {check.body}
          </div>
        </StartBox>
      )
    )
  const extras = others.map((r) => r.github)
  const start = (): void => {
    onClose()
    onStart(
      extras.filter((g) => picked.includes(g)),
      mainRepo ? undefined : main,
      picking
    )
  }
  return (
    <StartBox
      title={`Start ticket in ${project.name}`}
      onClose={onClose}
      onSubmit={main ? start : undefined}
      footer={
        <StartButtons disabled={!main} onStart={start}>
          Start
        </StartButtons>
      }
    >
      <div className="flex items-baseline gap-2 rounded-card bg-card px-3 py-2.5 [overflow-wrap:anywhere]">
        <span className="shrink-0 font-mono text-fg-3">{ticketLabel(ticket)}</span>
        <span className="font-medium">{ticket.title}</span>
      </div>
      <p className="text-fg-2 [overflow-wrap:anywhere]">
        {main
          ? `Runs Claude Code in a new worktree of ${main}.`
          : 'Choose the repo the worktree goes in.'}
      </p>
      <div className="flex flex-wrap gap-2">
        {mainRepo ? (
          <FixedRepo github={mainRepo.github} />
        ) : (
          <ChoiceChip
            label="Repo for the worktree"
            icon={BookMarked}
            options={repos.map((r) => ({ value: r.github, label: r.github }))}
            value={main}
            onChange={setChosen}
            need={!main}
          />
        )}
        {main && others.length > 0 && (
          <ReposChip
            options={extras}
            value={extras.filter((g) => picked.includes(g))}
            onChange={setPicked}
          />
        )}
      </div>
    </StartBox>
  )
}
