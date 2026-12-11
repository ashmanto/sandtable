import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { rulesOf, rulesProblem } from '../../../shared/routines'

/** An **Allowed without asking** field: one permission rule per line, with `help` or the first rule's problem under it. */
export function RulesField({
  id,
  value,
  onChange,
  help,
  label
}: {
  id: string
  value: string
  onChange: (text: string) => void
  help: string
  label?: string
}): React.JSX.Element {
  const problem = rulesProblem(rulesOf(value))
  return (
    <>
      <Textarea
        id={id}
        aria-label={label}
        aria-describedby={`${id}-help`}
        placeholder="Bash(npm outdated)"
        spellCheck={false}
        rows={2}
        className="max-h-40 font-mono"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <p id={`${id}-help`} className={cn('text-xs', problem ? 'text-danger' : 'text-fg-2')}>
        {problem ?? help}
      </p>
    </>
  )
}
