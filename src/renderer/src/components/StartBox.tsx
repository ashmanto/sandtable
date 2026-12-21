import { useEffect, useEffectEvent, useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { SheetClose, SheetContent } from '@/components/ui/sheet'
import { usePhone, useTouch } from '@/hooks/usePhone'
import { useSheetDrag } from '@/hooks/useSheetDrag'
import { cn } from '@/lib/utils'
import { Tip } from './Tip'

function useAboveKeyboard(on: boolean): React.CSSProperties | undefined {
  const [fit, setFit] = useState<React.CSSProperties>()
  useEffect(() => {
    const vv = window.visualViewport
    if (!on || !vv) return
    const update = (): void =>
      setFit({
        bottom: Math.max(0, innerHeight - vv.height - vv.offsetTop),
        maxHeight: `calc(${vv.height}px - max(24px, env(safe-area-inset-top)))`
      })
    update()
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
    }
  }, [on])
  return fit
}

function AfterExit({ open, onClose }: { open: boolean; onClose: () => void }): null {
  const exited = useEffectEvent(() => {
    if (!open) onClose()
  })
  useEffect(() => () => queueMicrotask(exited), [])
  return null
}

/** A start box footer button, 44 px tall on a touch screen. */
export function BoxButton({
  className,
  ...props
}: React.ComponentProps<typeof Button>): React.JSX.Element {
  const touch = useTouch()
  return (
    <Button size={touch ? 'lg' : 'default'} className={cn(touch && 'h-11', className)} {...props} />
  )
}

/** A start box's Cancel, which closes it the way Close does. */
export function CancelButton({ disabled }: { disabled?: boolean }): React.JSX.Element {
  return (
    <SheetClose asChild>
      <BoxButton variant="outline" disabled={disabled}>
        Cancel
      </BoxButton>
    </SheetClose>
  )
}

/** A start box footer's desk-only Cancel and its Start button with the ⌘↩ hint. */
export function StartButtons({
  busy,
  disabled,
  onStart,
  children
}: {
  busy?: boolean
  disabled?: boolean
  onStart: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const phone = usePhone()
  return (
    <>
      {!phone && <CancelButton disabled={busy} />}
      <BoxButton disabled={disabled} onClick={onStart}>
        {children}
        {!phone && (
          <span aria-hidden className="text-[11px] opacity-60">
            ⌘↩
          </span>
        )}
      </BoxButton>
    </>
  )
}

/** The box a session starts from: a dialog on a desk, a bottom sheet you can drag down on a phone; ⌘↩ submits it. */
export function StartBox({
  title,
  children,
  footer,
  busy,
  onClose,
  onClosing,
  onSubmit
}: {
  title: React.ReactNode
  children: React.ReactNode
  footer?: React.ReactNode
  busy?: boolean
  onClose: () => void
  onClosing?: () => void
  onSubmit?: () => void
}): React.JSX.Element {
  const phone = usePhone()
  const [open, setOpen] = useState(true)
  const shut = (): void => {
    onClosing?.()
    if (phone) setOpen(false)
    else onClose()
  }
  const { sheet, handle } = useSheetDrag<HTMLDivElement>(shut)
  const fit = useAboveKeyboard(phone)
  const submitKey = (e: React.KeyboardEvent): void => {
    if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || busy || e.defaultPrevented) return
    if (!open || !e.currentTarget.contains(e.target as Node)) return
    e.preventDefault()
    onSubmit?.()
  }
  const foot = footer && (
    <div className="flex flex-wrap items-center justify-end gap-2">{footer}</div>
  )
  return (
    <Dialog open={open || !phone} onOpenChange={(next) => !next && !busy && shut()}>
      {phone ? (
        <SheetContent
          ref={sheet}
          side="bottom"
          scrim
          data-slot="start-sheet"
          aria-describedby={undefined}
          style={fit}
          className="data-[state=closed]:pointer-events-none"
          onKeyDown={submitKey}
        >
          <AfterExit open={open} onClose={onClose} />
          <div
            data-slot="sheet-handle"
            aria-hidden
            className="grid h-5 shrink-0 cursor-grab touch-none place-items-center"
            {...(busy ? {} : handle)}
          >
            <div className="h-1.25 w-9 rounded-full bg-line-2" />
          </div>
          <div className="flex shrink-0 items-start gap-2 pr-1 pl-4">
            <DialogTitle className="min-w-0 flex-1 py-2.5 text-base [overflow-wrap:anywhere]">
              {title}
            </DialogTitle>
            {!busy && (
              <SheetClose asChild>
                <Tip label="Close">
                  <Button variant="ghost" size="icon-lg" className="text-fg-3">
                    <X />
                  </Button>
                </Tip>
              </SheetClose>
            )}
          </div>
          <div className="grid min-h-0 grid-cols-[minmax(0,1fr)] gap-3 overflow-y-auto overscroll-contain px-4 pt-1 pb-4">
            {children}
          </div>
          {foot && <div className="shrink-0 px-4 pb-4">{foot}</div>}
        </SheetContent>
      ) : (
        <DialogContent showCloseButton={!busy} aria-describedby={undefined} onKeyDown={submitKey}>
          <DialogTitle className="pr-6 [overflow-wrap:anywhere]">{title}</DialogTitle>
          {children}
          {foot}
        </DialogContent>
      )}
    </Dialog>
  )
}
