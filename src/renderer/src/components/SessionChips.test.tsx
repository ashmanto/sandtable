import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SandtableApi } from '../../../shared/api'
import { prepareText } from '../../../shared/compact'
import { resetsText, type SessionStatus } from '../../../shared/sessionStatus'
import type { ConversationEntry, SessionRecord } from '../../../shared/types'
import { fakeSandtable, session, status } from '../test/fixtures'
import { CompactLine, SessionChips } from './SessionChips'

let api: SandtableApi
const NOW = new Date('2026-10-30T14:00:00')
const at = (hhmm: string): number => new Date(`2026-10-30T${hhmm}:00`).getTime()

const idle = session('T1', { id: 's1', state: 'idle' })
const waiting = session('T1', { id: 's1', state: 'needsYou' })

const chips = async (
  s: SessionStatus | null,
  over: { session?: SessionRecord; permissionMode?: string | null; phone?: boolean } = {}
): Promise<void> => {
  vi.mocked(api.sessions.status).mockResolvedValue(s)
  render(
    <SessionChips
      session={over.session ?? idle}
      permissionMode={over.permissionMode ?? null}
      phone={over.phone ?? false}
    />
  )
  await act(async () => {})
}

const line = async (
  s: SessionStatus | null,
  over: { session?: SessionRecord; entries?: ConversationEntry[] } = {}
): Promise<void> => {
  vi.mocked(api.sessions.status).mockResolvedValue(s)
  render(<CompactLine session={over.session ?? waiting} entries={over.entries ?? []} />)
  await act(async () => {})
}

const openMenu = (name: RegExp): Promise<void> =>
  userEvent.click(screen.getByRole('button', { name }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  api = fakeSandtable()
})
afterEach(() => vi.useRealTimers())

describe('SessionChips', () => {
  it('shows the model and effort, the context ring, and the 5-hour limit', async () => {
    await chips(status())
    expect(screen.getByRole('button', { name: /Opus 5\.5, High effort/ })).toHaveTextContent(
      'Opus 5.5·High'
    )
    expect(screen.getByRole('button', { name: 'Context window 42% used' })).toBeVisible()
    expect(screen.getByRole('button', { name: '5-hour limit 31% used' })).toBeVisible()
  })

  it('names a chip past its threshold, and says near limit on the limit chip', async () => {
    await chips(status({ contextPct: 86, fiveHour: { pct: 93, resetsAt: at('15:20') } }))
    const context = screen.getByRole('button', { name: 'Context window 86% used, nearly full' })
    expect(context).toHaveTextContent(/^86%$/)
    expect(
      screen.getByRole('button', { name: '5-hour limit 93% used, near limit' })
    ).toHaveTextContent('5h93%·near limit')
  })

  it('warns on the limit chip when only the 7-day limit is near', async () => {
    await chips(status({ sevenDay: { pct: 92, resetsAt: at('18:00') } }))
    expect(
      screen.getByRole('button', { name: '5-hour limit 31% used, 7-day near limit' })
    ).toHaveTextContent('5h31%·7-day near limit')
  })

  it('tells the context size and the limits in the chips’ tooltips', async () => {
    await chips(status())
    await userEvent.hover(screen.getByRole('button', { name: /Context window/ }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('84K of 200K')
    cleanup()
    await chips(status())
    await userEvent.hover(screen.getByRole('button', { name: /5-hour limit/ }))
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent(resetsText(at('15:20'), NOW))
    expect(tip).toHaveTextContent('7-day limit 61%')
  })

  it('opens a chip’s lines in a popover on a click, and closes it on Esc or a click outside', async () => {
    await chips(status())
    await userEvent.click(screen.getByRole('button', { name: /Context window/ }))
    const ctx = await screen.findByRole('dialog', { name: 'Context window' })
    expect(ctx).toHaveTextContent('Context window 42%')
    expect(ctx).toHaveTextContent('84K of 200K')
    expect(ctx).toHaveAccessibleDescription(/84K of 200K/)
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: /5-hour limit/ }))
    const five = await screen.findByRole('dialog', { name: '5-hour limit' })
    expect(five).toHaveTextContent(resetsText(at('15:20'), NOW))
    expect(five).toHaveTextContent('7-day limit 61%')
    await userEvent.click(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens and closes the popover on a tap', async () => {
    await chips(status())
    const pill = screen.getByRole('button', { name: /5-hour limit/ })
    await userEvent.pointer({ keys: '[TouchA]', target: pill })
    expect(await screen.findByRole('dialog', { name: '5-hour limit' })).toHaveTextContent(
      '7-day limit 61%'
    )
    await userEvent.pointer({ keys: '[TouchA]', target: document.body })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows only the percentage in the context popover when the size isn’t reported', async () => {
    await chips(status({ contextSize: null, contextUsed: null }))
    await userEvent.click(screen.getByRole('button', { name: /Context window/ }))
    expect(await screen.findByRole('dialog', { name: 'Context window' })).toHaveTextContent(
      /^Context window 42%$/
    )
  })

  it('shows only the model chip before Claude’s first reply', async () => {
    await chips(status({ contextPct: null, fiveHour: null, sevenDay: null }))
    expect(screen.getByRole('button', { name: /Opus 5\.5/ })).toBeVisible()
    expect(screen.queryByRole('button', { name: /Context window/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /5-hour limit/ })).toBeNull()
  })

  it('leaves out a 5-hour limit that already reset', async () => {
    await chips(status({ fiveHour: { pct: 31, resetsAt: at('13:00') } }))
    expect(screen.queryByRole('button', { name: /5-hour limit/ })).toBeNull()
  })

  it('drops the effort word on a phone', async () => {
    await chips(status(), { phone: true })
    expect(screen.getByRole('button', { name: /Opus 5\.5, High effort/ })).toHaveTextContent(
      /^Opus 5\.5$/
    )
  })

  it('names the saved model until Claude Code reports one', async () => {
    await chips(status({ model: null, effort: null }), {
      session: session('T1', { id: 's1', state: 'idle', model: 'sonnet', effort: 'low' })
    })
    expect(screen.getByRole('button', { name: /^Sonnet, Low effort/ })).toHaveTextContent(
      'Sonnet·Low'
    )
  })

  it('checks the reported model when the session has none saved and switches on a pick', async () => {
    await chips(status({ model: 'Sonnet 5.5' }))
    await openMenu(/Sonnet 5\.5/)
    expect(screen.getByRole('menuitemradio', { name: 'Sonnet' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Opus' }))
    expect(api.sessions.setModel).toHaveBeenCalledWith('s1', { model: 'opus' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('restarts nothing on a pick of the model or effort already checked', async () => {
    await chips(status({ model: 'Sonnet 5.5' }))
    await openMenu(/Sonnet 5\.5/)
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Sonnet' }))
    await openMenu(/Sonnet 5\.5/)
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'High' }))
    expect(api.sessions.setModel).not.toHaveBeenCalled()
  })

  it('picks an effort', async () => {
    await chips(status())
    await openMenu(/Opus 5\.5/)
    expect(screen.getByRole('menuitemradio', { name: 'High' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Extra high' }))
    expect(api.sessions.setModel).toHaveBeenCalledWith('s1', { effort: 'xhigh' })
  })

  it('checks the saved effort over the reported one', async () => {
    await chips(status(), { session: session('T1', { id: 's1', state: 'idle', effort: 'max' }) })
    await openMenu(/Opus 5\.5/)
    expect(screen.getByRole('menuitemradio', { name: 'Max' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
  })

  it('disables the menu while Claude works', async () => {
    await chips(status(), { session: session('T1', { id: 's1', state: 'running' }) })
    await openMenu(/Opus 5\.5/)
    expect(screen.getByRole('menuitemradio', { name: 'Opus' })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
    expect(screen.getByRole('menuitemradio', { name: 'Low' })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
    expect(screen.getByText('Change these after Claude stops working.')).toBeVisible()
  })

  it('disables the menu while Claude asks', async () => {
    await chips(status(), { session: { ...waiting, asking: true } })
    await openMenu(/Opus 5\.5/)
    expect(screen.getByRole('menuitemradio', { name: 'Haiku' })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
    expect(screen.getByText('Answer Claude first.')).toBeVisible()
  })

  it('shows the permission mode in the menu footer', async () => {
    await chips(status(), { permissionMode: 'acceptEdits' })
    await openMenu(/Opus 5\.5/)
    expect(screen.getByText('Permissions: Accept edits')).toBeVisible()
  })

  it('shows a refusal', async () => {
    vi.mocked(api.sessions.setModel).mockRejectedValueOnce(
      new Error('Wait until Claude stops working.')
    )
    await chips(status())
    await openMenu(/Opus 5\.5/)
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Haiku' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Wait until Claude stops working.')
  })

  it('clears a refusal when the menu opens again', async () => {
    vi.mocked(api.sessions.setModel).mockRejectedValueOnce(
      new Error('Wait until Claude stops working.')
    )
    await chips(status())
    await openMenu(/Opus 5\.5/)
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Haiku' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await openMenu(/Opus 5\.5/)
    expect(screen.queryByText('Wait until Claude stops working.')).toBeNull()
  })
})

describe('CompactLine', () => {
  it('shows the compact line from 80% context', async () => {
    await line(status({ contextPct: 80 }))
    expect(screen.getByText('Context nearly full.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Prepare to compact' })).toBeVisible()
    cleanup()
    await line(status({ contextPct: 79 }))
    expect(screen.queryByText('Context nearly full.')).toBeNull()
  })

  it('prepares, then compacts, each on a click', async () => {
    await line(status({ contextPct: 84 }))
    await userEvent.click(screen.getByRole('button', { name: 'Prepare to compact' }))
    expect(api.sessions.compact).toHaveBeenCalledWith('s1', 'prepare')
    cleanup()
    await line(status({ contextPct: 84 }), {
      entries: [
        { kind: 'user', text: prepareText('/f') },
        { kind: 'assistant', text: 'Ready' }
      ]
    })
    await userEvent.click(screen.getByRole('button', { name: 'Compact' }))
    expect(api.sessions.compact).toHaveBeenCalledWith('s1', 'compact')
  })

  it('stays disabled after a click until the conversation moves on', async () => {
    const entries: ConversationEntry[] = [{ kind: 'user', text: prepareText('/f') }]
    vi.mocked(api.sessions.status).mockResolvedValue(status({ contextPct: 84 }))
    const { rerender } = render(<CompactLine session={waiting} entries={entries} />)
    await act(async () => {})
    await userEvent.click(screen.getByRole('button', { name: 'Compact' }))
    expect(screen.getByRole('button', { name: 'Compact' })).toBeDisabled()
    expect(screen.getByText('Compacting…')).toBeInTheDocument()
    const submitted: ConversationEntry[] = [...entries, { kind: 'user', text: '/compact Keep' }]
    rerender(<CompactLine session={waiting} entries={submitted} />)
    expect(screen.getByRole('button', { name: 'Compact' })).toBeDisabled()
    const compacted: ConversationEntry[] = [
      ...submitted,
      { kind: 'compact', at: '', trigger: 'manual' }
    ]
    rerender(<CompactLine session={waiting} entries={compacted} />)
    expect(screen.getByRole('button', { name: 'Prepare to compact' })).toBeEnabled()
  })

  it('disables compacting while Claude works or asks, and says why', async () => {
    await line(status({ contextPct: 84 }), { session: session('T1', { id: 's1' }) })
    expect(screen.getByRole('button', { name: 'Prepare to compact' })).toBeDisabled()
    expect(screen.getByText('After Claude stops working')).toBeInTheDocument()
    cleanup()
    await line(status({ contextPct: 84 }), { session: { ...waiting, asking: true } })
    expect(screen.getByRole('button', { name: 'Prepare to compact' })).toBeDisabled()
    expect(screen.getByText('After you answer Claude')).toBeInTheDocument()
  })

  it('shows why compacting was refused', async () => {
    vi.mocked(api.sessions.compact).mockRejectedValueOnce(
      new Error('The session is still starting.')
    )
    await line(status({ contextPct: 84 }))
    await userEvent.click(screen.getByRole('button', { name: 'Prepare to compact' }))
    expect(screen.getByRole('alert')).toHaveTextContent('The session is still starting.')
  })
})
