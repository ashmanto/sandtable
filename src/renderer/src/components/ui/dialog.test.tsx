import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { onPhone } from '../../test/fixtures'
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
      'inset-0 h-dvh max-h-none w-full max-w-none translate-none rounded-none ring-0 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]'
    )
    expect(dialog).not.toHaveClass('top-[50%]')
    expect(dialog).not.toHaveClass('h-[min(640px,calc(100vh-2rem))]')
  })

  it('puts a 44 px close button in reach at the top on a phone, clear of the safe area', () => {
    onPhone()
    web.on = true
    open()
    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass(
      'top-[calc(env(safe-area-inset-top)+4px)] right-[calc(env(safe-area-inset-right)+4px)] size-11'
    )
  })
})
