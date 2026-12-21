import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { onPhone } from '../test/fixtures'
import { StartBox } from './StartBox'

const web = vi.hoisted(() => ({ on: false }))
vi.mock('@/lib/webTransport', async (load) => ({
  ...(await load<typeof import('@/lib/webTransport')>()),
  isWeb: () => web.on
}))

afterEach(() => {
  web.on = false
  vi.unstubAllGlobals()
})

const box = (
  props: Partial<React.ComponentProps<typeof StartBox>> = {}
): { onClose: () => void; onSubmit: () => void } => {
  const onClose = vi.fn()
  const onSubmit = vi.fn()
  render(
    <StartBox
      title="New session in Shop"
      footer={<button type="button">Start</button>}
      onClose={onClose}
      onSubmit={onSubmit}
      {...props}
    >
      <textarea aria-label="First message" />
    </StartBox>
  )
  return { onClose, onSubmit }
}

it('starts on ⌘↵ or Ctrl+↵ from anywhere in the box', async () => {
  const { onSubmit } = box()
  expect(screen.getByRole('dialog', { name: 'New session in Shop' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('textbox', { name: 'First message' }))
  await userEvent.keyboard('{Meta>}{Enter}{/Meta}')
  await userEvent.keyboard('{Control>}{Enter}{/Control}')
  await userEvent.keyboard('{Enter}')
  expect(onSubmit).toHaveBeenCalledTimes(2)
})

it('closes on Escape, but not while busy', async () => {
  const idle = box()
  await userEvent.keyboard('{Escape}')
  expect(idle.onClose).toHaveBeenCalledOnce()
})

it('stays open and offers no Close while busy', async () => {
  const { onClose, onSubmit } = box({ busy: true })
  expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument()
  await userEvent.keyboard('{Escape}')
  await userEvent.keyboard('{Meta>}{Enter}{/Meta}')
  expect(onClose).not.toHaveBeenCalled()
  expect(onSubmit).not.toHaveBeenCalled()
})

describe('on a phone', () => {
  it('is a bottom sheet with a grab handle and a 44 px Close', async () => {
    web.on = true
    onPhone()
    const { onClose } = box()
    const sheet = screen.getByRole('dialog', { name: 'New session in Shop' })
    expect(sheet).toHaveAttribute('data-slot', 'start-sheet')
    expect(sheet.querySelector('[data-slot=sheet-handle]')).toBeInTheDocument()
    const close = screen.getByRole('button', { name: 'Close' })
    expect(close).toHaveClass('size-11')
    await userEvent.click(close)
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('closes when its handle is dragged down, not up', () => {
    web.on = true
    onPhone()
    const { onClose } = box()
    const sheet = screen.getByRole('dialog')
    const handle = sheet.querySelector('[data-slot=sheet-handle]')!
    Object.defineProperty(sheet, 'offsetHeight', { value: 600 })
    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 100 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 40 })
    expect(sheet.style.transform).toMatch(/translateY\(-/)
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 40 })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.pointerDown(handle, { pointerId: 2, clientY: 100 })
    fireEvent.pointerMove(handle, { pointerId: 2, clientY: 300 })
    fireEvent.pointerUp(handle, { pointerId: 2, clientY: 300 })
    expect(onClose).toHaveBeenCalledOnce()
  })
})
