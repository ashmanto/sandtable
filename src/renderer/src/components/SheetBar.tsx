import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SheetClose, SheetTitle } from '@/components/ui/sheet'
import { useTouch } from '@/hooks/usePhone'
import { cn } from '@/lib/utils'
import { Tip } from './Tip'

/** A sheet's 44 px header bar: its title, anything passed as children, and Close. */
export function SheetBar({
  title,
  closeDisabled,
  children
}: {
  title: string
  closeDisabled?: boolean
  children?: React.ReactNode
}): React.JSX.Element {
  const touch = useTouch()
  return (
    <div
      className={cn('flex h-11 shrink-0 items-center gap-2 border-b pl-4', touch ? 'pr-1' : 'pr-2')}
    >
      <SheetTitle className="min-w-0 flex-1 truncate">{title}</SheetTitle>
      {children}
      <SheetClose asChild>
        <Tip label="Close">
          <Button variant="ghost" size={touch ? 'icon-lg' : 'icon-sm'} disabled={closeDisabled}>
            <X />
          </Button>
        </Tip>
      </SheetClose>
    </div>
  )
}
