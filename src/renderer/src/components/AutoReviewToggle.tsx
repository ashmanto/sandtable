import { ScanSearch } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { plural } from '@/lib/utils'
import { clock } from '../../../shared/time'
import { AUTO_REVIEW_ROUNDS, type Project, type SessionRecord } from '../../../shared/types'
import { SwitchRow } from './SwitchRow'

/** The side panel's Automatic review switch for a ticket session, with the round that runs. */
export function AutoReviewToggle({
  session,
  project,
  onOpenChanges
}: {
  session: SessionRecord
  project: Project
  onOpenChanges?: () => void
}): React.JSX.Element {
  const on = session.autoReview?.on ?? !!project.autoReview
  const round = session.state === 'reviewing' ? session.reviewRounds?.at(-1) : undefined
  return (
    <SwitchRow
      label="Automatic review"
      note="Review the changes when Claude ends its turn with an open pull request"
      checked={on}
      save={(next) => window.sandtable.sessions.setAutoReview(session.id, next)}
    >
      {round && (
        <div className="flex flex-col gap-1.5 rounded-card bg-blue-soft p-3">
          <p className="flex items-center gap-1.5 text-sm font-medium text-blue">
            <ScanSearch aria-hidden className="size-3.5 soft-pulse" />
            Reviewing
          </p>
          <p className="text-fg-3">
            Round {round.round} of {AUTO_REVIEW_ROUNDS} · {plural(round.files, 'changed file')} ·
            started {clock(round.startedAt)}. High findings go to Claude when it ends.
          </p>
          {onOpenChanges && (
            <Button size="xs" variant="outline" className="w-fit" onClick={onOpenChanges}>
              Open Changes
            </Button>
          )}
        </div>
      )}
    </SwitchRow>
  )
}
