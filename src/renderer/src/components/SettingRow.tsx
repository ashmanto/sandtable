/** A Settings row's `card` surface. */
export const card = 'flex items-center gap-4 rounded-card bg-card p-4'

/** A Settings row: the label and its helper line on the left, the control on the right. */
export function Row({
  id,
  label,
  help,
  children
}: {
  id: string
  label: string
  help?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className={card}>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <label htmlFor={id}>{label}</label>
        {help && (
          <span id={`${id}-help`} className="text-xs text-fg-2">
            {help}
          </span>
        )}
      </span>
      {children}
    </div>
  )
}
