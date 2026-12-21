import { cn } from '@/lib/utils'

/** A radio choice in a box with a title and an optional line of help under it. */
export function RadioBox({
  name,
  checked,
  title,
  help,
  autoFocus,
  disabled,
  onChange
}: {
  name: string
  checked: boolean
  title: React.ReactNode
  help?: string
  autoFocus?: boolean
  disabled?: boolean
  onChange: () => void
}): React.JSX.Element {
  return (
    <label
      className={cn(
        'highlight relative flex w-full items-start gap-2.5 rounded-card bg-fg/5 px-3 py-2.5 text-left hover:bg-fg/8 has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50',
        checked && 'bg-fg/8',
        disabled && 'opacity-50'
      )}
    >
      <input
        type="radio"
        name={name}
        checked={checked}
        autoFocus={autoFocus}
        disabled={disabled}
        onChange={onChange}
        className="sr-only"
      />
      <span
        aria-hidden
        className={cn(
          'mt-0.5 grid size-3.5 shrink-0 place-items-center rounded-full border border-line-2',
          checked && 'border-foreground'
        )}
      >
        {checked && <span className="size-1.5 rounded-full bg-foreground" />}
      </span>
      <span>
        <span className="block font-medium">{title}</span>{' '}
        {help && <span className="mt-0.5 block text-xs text-fg-2">{help}</span>}
      </span>
    </label>
  )
}

const heading = 'text-xs font-medium text-muted-foreground'

/** A field's heading, a label when `htmlFor` is given, with a mark beside it outside its name. */
export function FieldHeading({
  id,
  htmlFor,
  mark,
  className = heading,
  children
}: {
  id?: string
  htmlFor?: string
  mark?: React.ReactNode
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-2">
      {htmlFor ? (
        <label htmlFor={htmlFor} className={className}>
          {children}
        </label>
      ) : (
        <p id={id} className={className}>
          {children}
        </p>
      )}
      {mark}
    </div>
  )
}
