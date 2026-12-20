import { act, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useHeaderFolds } from './useHeaderFolds'

let resize: () => void
let room: number
let content: number[]

beforeEach(() => {
  content = [1100, 1000, 900]
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        resize = () => act(cb)
      }
      observe = vi.fn()
      disconnect = vi.fn()
    }
  )
})
afterEach(() => vi.unstubAllGlobals())

function Header({ steps = 2 }: { steps?: number }): React.JSX.Element {
  const ref = useRef<HTMLElement>(null)
  const folds = useHeaderFolds(ref, steps)
  return (
    <header
      ref={(el) => {
        ref.current = el
        if (!el) return
        Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => room })
        Object.defineProperty(el, 'scrollWidth', {
          configurable: true,
          get: () => Math.max(room, content[Number(el.textContent)])
        })
      }}
    >
      {folds}
    </header>
  )
}

it('folds one step at a time until the content fits', () => {
  room = 950
  render(<Header />)
  expect(screen.getByRole('banner')).toHaveTextContent('2')
})

it('stops at the last step when the content still overflows', () => {
  room = 800
  render(<Header />)
  expect(screen.getByRole('banner')).toHaveTextContent('2')
})

it('unfolds one step per width it needed', () => {
  room = 950
  render(<Header />)
  room = 1000
  resize()
  expect(screen.getByRole('banner')).toHaveTextContent('1')
  room = 1100
  resize()
  expect(screen.getByRole('banner')).toHaveTextContent('0')
})

it('stays folded until the header is as wide as the step needed', () => {
  room = 950
  render(<Header />)
  room = 990
  resize()
  expect(screen.getByRole('banner')).toHaveTextContent('2')
})

it('folds again when the content grows', () => {
  room = 1050
  content = [1000, 1000, 900]
  const { rerender } = render(<Header />)
  expect(screen.getByRole('banner')).toHaveTextContent('0')
  content = [1100, 1000, 900]
  rerender(<Header />)
  expect(screen.getByRole('banner')).toHaveTextContent('1')
})
