import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { onPhone, onTablet } from '../../test/fixtures'
import { Dialog, DialogContent, DialogTitle } from './dialog'

const web = vi.hoisted(() => ({ on: false }))
vi.mock('@/lib/webTransport', async (load) => ({
  ...(await load<typeof import('@/lib/webTransport')>()),
  isWeb: () => web.on
}))

const open = (className?: string): void => {
  render(
    <Dialog open>
      <DialogContent aria-describedby={undefined} className={className}>
        <DialogTitle>Rename</DialogTitle>
      </DialogContent>
    </Dialog>
  )
}

describe('DialogContent', () => {
  afterEach(() => {
    web.on = false
    vi.unstubAllGlobals()
  })

  it('centers a card on the desk with a 24 px close button', () => {
    open()
    expect(screen.getByRole('dialog')).toHaveClass(
      'top-[50%] max-w-[calc(100%-2rem)] rounded-card sm:max-w-md'
    )
    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass('top-3 right-3 size-6')
  })

  it('fills the screen on a phone, inside the safe areas, over any size the dialog sets', () => {
    onPhone()
    web.on = true
    open('h-[min(640px,calc(100vh-2rem))] sm:max-w-[880px]')
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveClass(
      'inset-0 h-dvh max-h-none w-full max-w-none translate-none rounded-none ring-0 safe-areas'
    )
    expect(dialog).not.toHaveClass('top-[50%]')
    expect(dialog).not.toHaveClass('h-[min(640px,calc(100vh-2rem))]')
  })

  it('holds its body to the dialog width, so a row that cannot wrap truncates instead', () => {
    open()
    expect(document.querySelector('[data-slot="dialog-body"]')).toHaveClass(
      'grid-cols-[minmax(0,1fr)]'
    )
  })

  it('puts a 44 px close button in reach at the top on a phone, clear of the safe area', () => {
    onPhone()
    web.on = true
    open()
    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass(
      'top-[calc(env(safe-area-inset-top)+4px)] right-[calc(env(safe-area-inset-right)+4px)] size-11'
    )
    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass(
      "[&_svg:not([class*='size-'])]:size-5"
    )
  })
  it('keeps the desk close button on an iPad, clear of the controls a desk dialog puts beside it', () => {
    onTablet()
    web.on = true
    open()
    expect(screen.getByRole('dialog')).not.toHaveClass('inset-0')
    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass('top-3 right-3 size-6')
  })
})
