import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { countLabel, type CardState, type Counted } from '@/lib/card'
import { SessionBadge, SessionCount } from './SessionBadge'

const NOW = new Date(2026, 9, 24, 12, 0)
const login = 'Login expired · Please run /login'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(NOW)
})
afterEach(() => vi.useRealTimers())

describe('SessionBadge stop', () => {
  it('shows Limit reached with its reset time', () => {
    render(
      <SessionBadge
        state="limitReached"
        stop={{ message: 'm', resetsAt: new Date(2026, 9, 24, 16, 0).getTime() }}
      />
    )
    expect(screen.getByText(/Limit reached/)).toHaveTextContent(/^Limit reached · Resets 16:00$/)
  })

  it('turns to Reset at once the reset time passes, without another render', async () => {
    const resetsAt = NOW.getTime() + 60_000
    render(<SessionBadge state="limitReached" stop={{ message: 'm', resetsAt }} />)
    expect(screen.getByText(/Limit reached/)).toHaveTextContent(/Resets 12:01$/)
    await act(() => vi.advanceTimersByTimeAsync(61_000))
    expect(screen.getByText(/Limit reached/)).toHaveTextContent(/Reset at 12:01$/)
  })

  it('shows Limit reached alone without a reset time', () => {
    render(<SessionBadge state="limitReached" stop={{ message: 'm' }} />)
    expect(screen.getByText(/Limit reached/)).toHaveTextContent(/^Limit reached$/)
  })

  it("shows API error with Claude Code's message as its tooltip", () => {
    render(<SessionBadge state="apiError" stop={{ message: login }} />)
    expect(screen.getByText('API error').closest('[title]')).toHaveAttribute('title', login)
  })

  it('gives screen readers the API error message', () => {
    render(<SessionBadge state="apiError" stop={{ message: login }} />)
    expect(screen.getByText('API error').closest('span')).toHaveTextContent(`API error: ${login}`)
  })

  it('has no tooltip outside the two stop states', () => {
    render(<SessionBadge state="running" stop={{ message: login }} />)
    expect(screen.getByText('Running').closest('[title]')).toBeNull()
  })

  it('shows neither word for a running session', () => {
    render(<SessionBadge state="running" />)
    expect(screen.queryByText(/Limit reached|API error/)).toBeNull()
  })
})

const dot = (el: Element): Element | null => el.querySelector('[data-slot=state-dot]')
const disc = (el: Element): Element | null => el.querySelector('[data-slot=state-disc]')
const narrow = '@max-[264px]/sidebar'

describe('SessionBadge look', () => {
  it.each<[CardState, string]>([
    ['needsYou', 'bg-amber'],
    ['running', 'bg-blue'],
    ['reviewing', 'bg-blue'],
    ['idle', 'bg-fg-2'],
    ['limitReached', 'bg-fg-2'],
    ['finished', 'bg-neutral'],
    ['done', 'bg-added'],
    ['apiError', 'bg-danger'],
    ['cantStart', 'bg-danger'],
    ['stalled', 'bg-danger']
  ])('shows %s as a dot in its color with no fill behind it', (state, color) => {
    const { container } = render(<SessionBadge state={state} />)
    expect(dot(container)).toHaveClass(color, 'size-2')
    expect(dot(container)).toHaveAttribute('aria-hidden')
    expect(disc(container)).toBeNull()
    expect(container.innerHTML).not.toContain('-soft')
  })

  it('shows Done, session open as a hollow dot', () => {
    const { container } = render(<SessionBadge state="doneOpen" />)
    expect(dot(container)).toHaveClass('inset-ring-[1.5px]', 'inset-ring-fg-3')
    expect(dot(container)?.className).not.toMatch(/\bbg-/)
  })

  it('makes only the Needs you word stand out', () => {
    render(<SessionBadge state="needsYou" />)
    render(<SessionBadge state="running" />)
    expect(screen.getByText('Needs you').parentElement).toHaveClass('text-fg', 'font-medium')
    expect(screen.getByText('Running').parentElement).toHaveClass('text-fg-2', 'font-normal')
  })

  it('pulses the Reviewing dot and keeps its disc steady', () => {
    const { container } = render(<SessionBadge state="reviewing" short />)
    expect(dot(container)).toHaveClass('soft-pulse')
    expect(disc(container)?.outerHTML).not.toContain('soft-pulse')
  })

  it('swaps the dot and word for the disc in a narrow sidebar', () => {
    const { container } = render(<SessionBadge state="idle" short />)
    expect(dot(container)).toHaveClass(`${narrow}:hidden`)
    expect(disc(container)).toHaveClass('hidden', `${narrow}:grid`, 'bg-fg-2', 'text-surface')
    expect(screen.getByText('Idle')).toHaveClass(`${narrow}:sr-only`)
  })
})

describe('SessionCount', () => {
  it.each(Object.keys(countLabel) as Counted[])(
    'shows the %s count as a disc and a number named in words',
    (state) => {
      render(<SessionCount state={state} count={2} />)
      const count = screen.getByRole('img', { name: countLabel[state](2) })
      expect(count).toHaveTextContent(/^2$/)
      expect(count).toHaveClass('bg-neutral-soft', 'text-fg-2', 'pl-0.5', 'pr-1.5')
      expect(disc(count)).toBeInTheDocument()
      expect(dot(count)).toBeNull()
    }
  )

  it("marks the outer shapes that the disc's styles hide where Lucide draws them", () => {
    const { container } = render(
      <>
        <SessionBadge state="stalled" short />
        <SessionCount state="done" count={1} />
        <SessionCount state="running" count={1} />
      </>
    )
    const shape = (selector: string): Element | null =>
      container.querySelector(`.state-glyph ${selector}`)
    expect(shape('.lucide-octagon-pause path:last-child')?.getAttribute('d')).toMatch(/z$/)
    expect(shape('.lucide-circle-check-big path:first-child')?.getAttribute('d')).toContain(
      'A10 10'
    )
    expect(shape(".lucide-circle-dot circle[r='10']")).toBeInTheDocument()
    expect(shape(".lucide-circle-dot circle[r='1']")).toBeInTheDocument()
  })

  it('keeps Done, session open as a dashed outline', () => {
    const { container } = render(<SessionCount state="doneOpen" count={1} />)
    expect(disc(container)).toHaveClass('text-fg-3')
    expect(disc(container)?.className).not.toMatch(/\bbg-/)
    expect(container.querySelector('.lucide-circle-dashed')).toHaveClass('size-4')
  })

  it('shows a count in words as a dot and the words, with no pill', () => {
    const { container } = render(<SessionCount state="needsYou" count={3} words />)
    expect(screen.getByText('3 need you')).toBeInTheDocument()
    expect(dot(container)).toHaveClass('bg-amber')
    expect(container.innerHTML).not.toContain('-soft')
  })
})
