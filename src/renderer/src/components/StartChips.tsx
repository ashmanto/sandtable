import { useRef, useState } from 'react'
import { BookMarked, Check, ChevronDown, Folder, GitBranch, type LucideIcon } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { Sheet, SheetClose, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { usePhone, useTouch } from '@/hooks/usePhone'
import { cn } from '@/lib/utils'
import { pill } from './ModelChoice'
import { bare } from './NewTicketComposer'
import { Tip } from './Tip'

type Row = { key: string; label: string; help?: string; on: boolean; pick: () => void }

const row =
  'flex min-h-12 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-base outline-none focus-visible:bg-surface-3 [overflow-wrap:anywhere] hover:bg-surface-3'

function Help({ text }: { text?: string }): React.ReactNode {
  return text && <span className="block text-xs text-fg-3">{text}</span>
}

function Chip({
  label,
  name,
  icon: Icon,
  text,
  named,
  set,
  need,
  multi,
  menu,
  rows
}: {
  label: string
  name: string
  icon?: LucideIcon
  text: string
  named?: boolean
  set?: boolean
  need?: boolean
  multi?: boolean
  menu: React.ReactNode
  rows: Row[]
}): React.JSX.Element {
  const phone = usePhone()
  const touch = useTouch()
  const [open, setOpen] = useState(false)
  const chip = useRef<HTMLButtonElement>(null)
  const button = (
    <button
      ref={chip}
      type="button"
      onClick={phone ? () => setOpen(true) : undefined}
      {...(phone && { 'aria-haspopup': 'dialog', 'aria-expanded': open })}
      className={cn(
        pill,
        'h-7 max-w-full gap-1.5 border border-line-2 bg-transparent px-2.5',
        touch && 'h-11 px-3 text-sm',
        (set || need) && 'text-fg',
        need && 'border-dashed'
      )}
    >
      {Icon && <Icon aria-hidden className="size-3.5 shrink-0" />}
      {named && <span className="shrink-0 text-fg-3">{label}</span>}
      <span className="truncate">{text}</span>
      <ChevronDown aria-hidden className="size-3 shrink-0" />
    </button>
  )
  if (!phone)
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Tip label={name}>{button}</Tip>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 max-w-80 overflow-y-auto">
          {menu}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  return (
    <>
      <Tip label={name}>{button}</Tip>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="bottom"
          scrim
          data-slot="chip-sheet"
          aria-describedby={undefined}
          className="max-h-[75dvh]"
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            chip.current?.focus()
          }}
        >
          <div className="flex items-center gap-2 pt-2 pr-2 pb-0.5 pl-4">
            <SheetTitle className="min-w-0 flex-1 py-2">{label}</SheetTitle>
            {multi && (
              <SheetClose asChild>
                <Button variant="ghost" size="lg" className="h-11">
                  Done
                </Button>
              </SheetClose>
            )}
          </div>
          <div className="overflow-y-auto overscroll-contain px-2 pb-2">
            {rows.map((r) => (
              <button
                key={r.key}
                type="button"
                aria-pressed={r.on}
                onClick={() => {
                  r.pick()
                  if (!multi) setOpen(false)
                }}
                className={row}
              >
                <Check aria-hidden className={cn('size-4 shrink-0', !r.on && 'invisible')} />
                <span className="min-w-0">
                  {r.label}
                  <Help text={r.help} />
                </span>
              </button>
            ))}
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}

/** A start box chip for one setting, with a menu of its choices; shows in `fg` once it differs from the value it opened with. */
export function ChoiceChip<T>({
  label,
  icon,
  options,
  value,
  onChange,
  named,
  need
}: {
  label: string
  icon?: LucideIcon
  options: { value: T; label: string; help?: string }[]
  value: T
  onChange: (value: T) => void
  named?: boolean
  need?: boolean
}): React.JSX.Element {
  const [initial] = useState(value)
  const at = options.findIndex((o) => o.value === value)
  const text = need ? 'Choose a repo' : (options[at]?.label ?? '')
  return (
    <Chip
      label={label}
      name={`${label}: ${text}`}
      icon={icon}
      text={text}
      named={named}
      set={value !== initial}
      need={need}
      menu={
        <DropdownMenuRadioGroup
          value={String(at)}
          onValueChange={(i) => onChange(options[Number(i)].value)}
        >
          {options.map((o, i) => (
            <DropdownMenuRadioItem key={i} value={String(i)}>
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {o.label}
                <Help text={o.help} />
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      }
      rows={options.map((o, i) => ({
        key: String(i),
        label: o.label,
        help: o.help,
        on: i === at,
        pick: () => onChange(o.value)
      }))}
    />
  )
}

/** The Where chip: the main checkout of the repo at `path`, or a new worktree. */
export function WhereChip({
  label,
  path,
  value,
  onChange
}: {
  label: string
  path?: string
  value: boolean
  onChange: (worktree: boolean) => void
}): React.JSX.Element {
  return (
    <ChoiceChip
      label={label}
      icon={value ? GitBranch : Folder}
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
      value={value}
      onChange={onChange}
    />
  )
}

/** A Repo chip: one of the project's repos. */
export function RepoChip({
  label,
  repos,
  value,
  onChange,
  need
}: {
  label: string
  repos: { github: string }[]
  value: string
  onChange: (github: string) => void
  need?: boolean
}): React.JSX.Element {
  return (
    <ChoiceChip
      label={label}
      icon={BookMarked}
      options={repos.map((r) => ({ value: r.github, label: r.github }))}
      value={value}
      onChange={onChange}
      need={need}
    />
  )
}

/** The **Extra repos** chip: a multi-select of the repos a ticket's session also gets. */
export function ReposChip({
  options,
  value,
  onChange
}: {
  options: string[]
  value: string[]
  onChange: (value: string[]) => void
}): React.JSX.Element {
  const picked = (repos: string[]): string => [...repos].sort().join()
  const [initial] = useState(() => picked(value))
  const toggle = (github: string): void =>
    onChange(value.includes(github) ? value.filter((g) => g !== github) : [...value, github])
  const text =
    value.length === 0
      ? 'None'
      : value.length <= 2
        ? value.map((g) => g.split('/').pop()).join(', ')
        : `${value.length} repos`
  return (
    <Chip
      label="Extra repos"
      name={`Extra repos: ${value.length ? value.join(', ') : 'None'}`}
      icon={BookMarked}
      text={text}
      named
      multi
      set={picked(value) !== initial}
      menu={options.map((g) => (
        <DropdownMenuCheckboxItem
          key={g}
          checked={value.includes(g)}
          onSelect={(e) => e.preventDefault()}
          onCheckedChange={() => toggle(g)}
          className="[overflow-wrap:anywhere]"
        >
          {g}
        </DropdownMenuCheckboxItem>
      ))}
      rows={options.map((g) => ({
        key: g,
        label: g,
        on: value.includes(g),
        pick: () => toggle(g)
      }))}
    />
  )
}

/** A ticket's one repo, shown where its Repo chip would be. */
export function FixedRepo({ github }: { github: string }): React.JSX.Element {
  const touch = useTouch()
  return (
    <Tip label={`Repo: ${github}`} aria-label={undefined}>
      <span
        tabIndex={0}
        className={cn(
          'inline-flex h-7 max-w-full items-center gap-1.5 rounded-full px-0.5 text-xs text-fg-2 outline-none focus-ring',
          touch && 'h-9 px-3 text-sm'
        )}
      >
        <BookMarked aria-hidden className="size-3.5 shrink-0" />
        <span className="sr-only">Repo: </span>
        <span className="truncate">{github}</span>
      </span>
    </Tip>
  )
}

/** The start box's first message: a borderless text box that grows with its text. */
export function ComposerMessage({
  id,
  value,
  onChange,
  placeholder,
  label
}: {
  id: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  label: string
}): React.JSX.Element {
  const phone = usePhone()
  return (
    <textarea
      id={id}
      aria-label={label}
      autoComplete="off"
      placeholder={placeholder}
      autoFocus={!phone}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(bare, 'max-h-[40vh] min-h-22 text-sm')}
    />
  )
}
