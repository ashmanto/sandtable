import { useContext } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, Ellipsis, Menu, PanelLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTouch } from '@/hooks/usePhone'
import { HeaderFrame, type Nav } from '@/lib/headerFrame'
import { cn } from '@/lib/utils'
import { SessionCount } from './SessionBadge'
import { Tip } from './Tip'

/** The top row of a view, which also drags the window. */
export function ViewHeader({
  tight = false,
  ref,
  children
}: {
  tight?: boolean
  ref?: React.Ref<HTMLElement>
  children: React.ReactNode
}): React.JSX.Element {
  const { inset, showSidebar, nav, needsYou, phone } = useContext(HeaderFrame)
  const touch = useTouch()
  const narrow = phone && tight
  return (
    <header
      ref={ref}
      className={cn(
        'drag flex shrink-0 items-center gap-3 px-4 whitespace-nowrap',
        touch ? 'h-14 text-base' : 'h-11',
        inset && 'pl-22',
        narrow && 'gap-2'
      )}
    >
      {showSidebar && (
        <>
          <Tip label="Show sidebar" shortcut={touch ? undefined : '⌃⌘S'}>
            <Button
              variant="ghost"
              size={touch ? 'icon-lg' : 'icon-sm'}
              className={cn(touch && '-ml-3')}
              onClick={showSidebar}
            >
              {touch ? <Menu /> : <PanelLeft />}
            </Button>
          </Tip>
          {nav && <NavButtons {...nav} />}
          {needsYou > 0 && <NeedsYouCount count={needsYou} icon={phone} bare={narrow} />}
          <HeaderRule />
        </>
      )}
      {children}
    </header>
  )
}

/** Go back and Go forward through the screens you visited, each disabled at its end of the history. */
export function NavButtons({ back, forward }: Nav): React.JSX.Element {
  return (
    <div className="flex shrink-0">
      <Tip label="Go back" shortcut="⌘[">
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-fg-2"
          disabled={!back}
          onClick={back}
        >
          <ChevronLeft />
        </Button>
      </Tip>
      <Tip label="Go forward" shortcut="⌘]">
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-fg-2"
          disabled={!forward}
          onClick={forward}
        >
          <ChevronRight />
        </Button>
      </Tip>
    </div>
  )
}

/** The thin rule between groups of values in a header. */
export function HeaderRule(): React.JSX.Element {
  return <span aria-hidden className="h-5 w-px shrink-0 bg-line" />
}

/** A full-height view with a Back button and its title in the header. */
export function BackView({
  title,
  onBack,
  children
}: {
  title: string
  onBack: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const touch = useTouch()
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <ViewHeader>
        <Tip label="Back">
          <Button
            variant="ghost"
            size={touch ? 'icon-lg' : 'icon-sm'}
            className={cn(touch && '-ml-2')}
            onClick={onBack}
          >
            <ArrowLeft />
          </Button>
        </Tip>
        <h1 className="font-medium">{title}</h1>
      </ViewHeader>
      {children}
    </div>
  )
}

/** The Needs you count in amber: in words, with `icon` after its icon, or `bare` as an icon and the number, labeled in words. */
export function NeedsYouCount({
  count,
  bare = false,
  icon = false,
  className
}: {
  count: number
  bare?: boolean
  icon?: boolean
  className?: string
}): React.JSX.Element {
  return (
    <SessionCount state="needsYou" count={count} words={!bare} icon={icon} className={className} />
  )
}

/** A header's More actions button, 44 px against the screen's edge on a touch screen, and its menu of `children`. */
export function MoreActions({
  disabled,
  buttonRef,
  onCloseAutoFocus,
  children
}: {
  disabled?: boolean
  buttonRef?: React.Ref<HTMLButtonElement>
  onCloseAutoFocus?: (e: Event) => void
  children: React.ReactNode
}): React.JSX.Element {
  const touch = useTouch()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Tip label="More actions">
          <Button
            ref={buttonRef}
            variant="ghost"
            size={touch ? 'icon-lg' : 'icon-sm'}
            className={cn(touch && '-mr-3')}
            disabled={disabled}
          >
            <Ellipsis />
          </Button>
        </Tip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={onCloseAutoFocus}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
