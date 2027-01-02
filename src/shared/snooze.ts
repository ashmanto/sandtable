const HOUR_MS = 3_600_000
const MORNING = 9

/** The times a snooze can end, in local time: mornings are 09:00, and Monday shows once when it's tomorrow. */
export function snoozeTimes(now: Date): { label: string; at: Date }[] {
  const morning = (days: number): Date =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, MORNING)
  const early = now < morning(0)
  const toMonday = (8 - now.getDay()) % 7 || 7
  return [
    { label: 'In 1 hour', at: new Date(now.getTime() + HOUR_MS) },
    { label: 'In 3 hours', at: new Date(now.getTime() + 3 * HOUR_MS) },
    early
      ? { label: 'This morning', at: morning(0) }
      : { label: 'Tomorrow morning', at: morning(1) },
    ...(early || toMonday > 1 ? [{ label: 'Monday morning', at: morning(toMonday) }] : [])
  ]
}
