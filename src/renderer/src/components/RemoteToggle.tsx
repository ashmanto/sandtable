import { RadioTower } from 'lucide-react'
import type { SessionRecord } from '../../../shared/types'
import { SwitchRow } from './SwitchRow'
import { Tip } from './Tip'

const HOVER =
  'Follow and steer this session from claude.ai or the Claude app on any device signed in to your account. Turning it off restarts Claude Code in the same conversation.'

/** The side panel's Remote Control switch for a session, with why it's disabled on hover. */
export function RemoteToggle({ session }: { session: SessionRecord }): React.JSX.Element {
  const on = !!session.remoteControl
  const why =
    on && session.state === 'running'
      ? 'Wait until the session needs you to turn Remote Control off'
      : !on && session.asking && session.state !== 'finished'
        ? 'Claude is asking you something. Answer it in the terminal first.'
        : undefined
  return (
    <SwitchRow
      label="Remote Control"
      note={why ?? 'Use this session from claude.ai or the Claude app'}
      more={why ? undefined : 'Turning it off restarts Claude Code in the same conversation.'}
      title={why ?? HOVER}
      checked={on}
      disabled={!!why}
      save={(next) => window.sandtable.sessions.setRemoteControl(session.id, next)}
    />
  )
}

/** A card's quiet mark that a session has Remote Control on. */
export function RemoteMark(): React.JSX.Element {
  return (
    <Tip label="Remote Control on">
      <span
        role="img"
        tabIndex={0}
        className="shrink-0 rounded-sm text-fg-3 outline-none focus-ring"
      >
        <RadioTower aria-hidden className="size-3.5" />
      </span>
    </Tip>
  )
}
