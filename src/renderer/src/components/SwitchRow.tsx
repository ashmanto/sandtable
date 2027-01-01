import { useId } from 'react'
import { Switch } from '@/components/ui/switch'
import { useRun } from '@/hooks/useRun'

/** A side panel switch with a note under its name; `more` is a description only screen readers hear. */
export function SwitchRow({
  label,
  note,
  more,
  title,
  checked,
  disabled,
  save,
  children
}: {
  label: string
  note: string
  more?: string
  title?: string
  checked: boolean
  disabled?: boolean
  save: (on: boolean) => Promise<void>
  children?: React.ReactNode
}): React.JSX.Element {
  const { error, pending, run } = useRun()
  const id = useId()
  return (
    <div className="flex flex-col gap-1.5">
      <div title={title} className="flex items-center justify-between gap-3">
        <span className="flex flex-col">
          <label htmlFor={id} className="text-sm">
            {label}
          </label>
          <span id={`${id}-note`} className="text-fg-3">
            {note}
          </span>
          {more && (
            <span id={`${id}-more`} className="sr-only">
              {more}
            </span>
          )}
        </span>
        <Switch
          id={id}
          aria-describedby={more ? `${id}-note ${id}-more` : `${id}-note`}
          checked={checked}
          disabled={pending || disabled}
          onCheckedChange={(next) => void run(() => save(next))}
        />
      </div>
      {children}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </div>
  )
}
