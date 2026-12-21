import { useState } from 'react'
import { BookMarked, Folder, Gauge, GitBranch, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { usePhone, useTouch } from '@/hooks/usePhone'
import { useWorktreeSetup } from '@/hooks/useWorktreeSetup'
import { cn, errorMessage } from '@/lib/utils'
import {
  EFFORT_CHOICES,
  MODEL_CHOICES,
  effortLabel,
  modelLabel,
  type Effort,
  type Model,
  type Project
} from '../../../shared/types'
import { SETUP_CANCELLED, SETUP_FAILED } from '../../../shared/worktreeSetup'
import { SetupBlock } from './SetupBlock'
import { ChoiceChip, ComposerMessage } from './StartChips'
import type { OpenRoutine } from './RoutineEditor'
import { StartBox } from './StartBox'

type Created = [string, string, boolean, undefined, string, Model | null, string, Effort | null]

/** Picks a repo and where a session without a ticket runs, starts it, and hands back its ID. */
export function NewSessionDialog({
  project,
  onCreated,
  onClose,
  onRoutine
}: {
  project: Project
  onCreated: (sessionId: string) => void
  onClose: () => void
  onRoutine: OpenRoutine
}): React.JSX.Element {
  const phone = usePhone()
  const touch = useTouch()
  const [github, setGithub] = useState(project.repos[0]?.github ?? '')
  const [worktree, setWorktree] = useState(false)
  const [message, setMessage] = useState('')
  const [model, setModel] = useState<Model | 'default'>(project.model ?? 'default')
  const [effort, setEffort] = useState<Effort | 'default'>(project.effort ?? 'default')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [failed, setFailed] = useState<Created | null>(null)
  const [sent, setSent] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [setupId] = useState(() => crypto.randomUUID())
  const progress = useWorktreeSetup(setupId)
  const path = project.repos.find((r) => r.github === github)?.path

  const start = async (
    args: Created = [
      project.id,
      github,
      worktree,
      undefined,
      message,
      model === 'default' ? null : model,
      setupId,
      effort === 'default' ? null : effort
    ],
    setup?: false
  ): Promise<void> => {
    setBusy(true)
    setError(null)
    setFailed(null)
    setSent(true)
    try {
      const [id, repo, wt, draft, first, m, sid, e] = args
      onCreated(
        await window.sandtable.sessions.create(id, repo, wt, draft, first, m, sid, setup, e)
      )
    } catch (err) {
      const reason = errorMessage(err)
      if (reason.startsWith(SETUP_FAILED)) setFailed(args)
      else if (!reason.startsWith(SETUP_CANCELLED)) setError(`Couldn't start: ${reason}`)
      setBusy(false)
    }
  }
  const cancelSetup = (): void => {
    setFailed(null)
    setCancelling(true)
    void window.sandtable.setup
      .cancel(setupId)
      .catch((err) => setError(`Couldn't cancel the setup: ${errorMessage(err)}`))
      .finally(() => setCancelling(false))
  }
  const close = (): void => {
    if (sent) cancelSetup()
    onClose()
  }

  const canStart = !busy && !cancelling && !failed
  const size = touch ? 'lg' : 'default'

  return (
    <StartBox
      title={`New session in ${project.name}`}
      busy={busy}
      onClose={close}
      onSubmit={canStart ? () => void start() : undefined}
      footer={
        <>
          <Button
            variant="ghost"
            size={size}
            disabled={busy}
            className={cn('mr-auto', touch && 'h-11')}
            onClick={() => {
              onRoutine(project, undefined, {
                repo: github,
                worktree,
                message,
                model: model === 'default' ? null : model,
                effort: effort === 'default' ? null : effort
              })
              close()
            }}
          >
            Save as routine
          </Button>
          {!phone && (
            <Button
              variant="outline"
              size={size}
              disabled={busy}
              className={cn(touch && 'h-11')}
              onClick={close}
            >
              Cancel
            </Button>
          )}
          <Button
            size={size}
            disabled={!canStart}
            className={cn(touch && 'h-11')}
            onClick={() => void start()}
          >
            {busy ? 'Starting' : 'Start'}
            {!phone && (
              <span aria-hidden className="text-[11px] opacity-60">
                ⌘↵
              </span>
            )}
          </Button>
        </>
      }
    >
      <ComposerMessage
        id="session-message"
        label="First message"
        placeholder="What should Claude do first? Leave it empty to type in the terminal."
        value={message}
        onChange={setMessage}
      />
      <div className="flex flex-wrap gap-2">
        {project.repos.length > 1 && (
          <ChoiceChip
            label="Repo"
            icon={BookMarked}
            options={project.repos.map((r) => ({ value: r.github, label: r.github }))}
            value={github}
            onChange={setGithub}
          />
        )}
        <ChoiceChip
          label="Where"
          icon={worktree ? GitBranch : Folder}
          options={[
            {
              value: false,
              label: 'Main checkout',
              help: `Runs in ${path}, the folder you also work in, so it can change your files there.`
            },
            {
              value: true,
              label: 'New worktree',
              help: 'Gets its own branch and worktree, for changing code.'
            }
          ]}
          value={worktree}
          onChange={setWorktree}
        />
        <ChoiceChip
          label="Model"
          named
          icon={Sparkles}
          options={MODEL_CHOICES.map((m) => ({ value: m, label: modelLabel(m) }))}
          value={model}
          onChange={setModel}
        />
        <ChoiceChip
          label="Effort"
          named
          icon={Gauge}
          options={EFFORT_CHOICES.map((e) => ({ value: e, label: effortLabel(e) }))}
          value={effort}
          onChange={setEffort}
        />
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
      {(failed || (busy && progress?.state === 'running')) && (
        <SetupBlock
          progress={progress}
          project={project}
          startAnyway={failed ? () => void start(failed, false) : undefined}
          cancel={cancelSetup}
        />
      )}
    </StartBox>
  )
}
