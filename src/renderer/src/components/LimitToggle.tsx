import { continueOn } from '../../../shared/sessions'
import type { Project, SessionRecord } from '../../../shared/types'
import { SwitchRow } from './SwitchRow'

/** The side panel's Continue after limit resets switch, on and disabled while Autopilot continues the session. */
export function LimitToggle({
  session,
  project
}: {
  session: SessionRecord
  project: Project
}): React.JSX.Element {
  const autopilot = !!project.autopilot && !!session.ticketKey
  return (
    <SwitchRow
      label="Continue after limit resets"
      note={
        autopilot
          ? 'Autopilot continues this session'
          : 'Ask Claude to continue 2 minutes after the reset'
      }
      checked={autopilot || continueOn(project, session)}
      disabled={autopilot}
      save={(on) => window.sandtable.sessions.setContinueAfterLimit(session.id, on)}
    />
  )
}
