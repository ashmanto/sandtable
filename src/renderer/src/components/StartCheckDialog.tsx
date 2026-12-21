import { DialogDescription } from '@/components/ui/dialog'
import { ticketLabel, type Service } from '../../../shared/repo'
import type { Triage } from '../../../shared/types'

/** The problems Start's check found, as a list. */
export function Problems({ problems }: { problems: string[] }): React.JSX.Element {
  return (
    <ul className="flex list-disc flex-col gap-1 pl-5">
      {problems.map((p) => (
        <li key={p}>{p}</li>
      ))}
    </ul>
  )
}

/** Claude's triage of a ticket: its area, new area labels, and blockers. */
export function TriageResult({
  triage,
  source
}: {
  triage: Triage
  source: Service
}): React.JSX.Element {
  const section = (title: string, children: React.ReactNode): React.JSX.Element => (
    <section className="flex flex-col gap-1">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  )
  return (
    <div className="flex flex-col gap-3">
      <DialogDescription>
        Apply writes these to {source}. Until then, nothing on {source} changes.
      </DialogDescription>
      {section('Area', <p className="font-mono">{triage.area}</p>)}
      {triage.newAreas.length > 0 &&
        section(
          'New area labels',
          <ul className="flex flex-col gap-1">
            {triage.newAreas.map((a) => (
              <li key={a.name}>{`${a.name} — ${a.description}`}</li>
            ))}
          </ul>
        )}
      {section(
        'Blocked by',
        triage.blockedBy.length === 0 ? (
          <p>None</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {triage.blockedBy.map((b) => (
              <li key={b.key}>{`${ticketLabel(b)} ${b.title}`}</li>
            ))}
          </ul>
        )
      )}
      {triage.reason && <p className="text-fg-2">{triage.reason}</p>}
    </div>
  )
}
