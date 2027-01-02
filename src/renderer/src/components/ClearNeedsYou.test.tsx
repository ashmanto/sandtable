import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { SandtableApi } from '../../../shared/api'
import type { SessionRecord } from '../../../shared/types'
import { fakeSandtable, session } from '../test/fixtures'
import { ClearNeedsYou } from './ClearNeedsYou'

const show = (over: Partial<SessionRecord>, icon = false): void =>
  void render(
    <TooltipProvider>
      <ClearNeedsYou
        session={session('octo/shop#1', { id: 's1', ...over })}
        run={(action) => action()}
        icon={icon}
      />
    </TooltipProvider>
  )
const button = (name: string): HTMLElement => screen.getByRole('button', { name })
const items = async (): Promise<(string | null)[]> =>
  within(await screen.findByRole('menu'))
    .getAllByRole('menuitem')
    .map((i) => i.textContent)
const snooze = { until: '2027-01-02T08:00:00.000Z', state: 'needsYou' as const }

describe('ClearNeedsYou', () => {
  let api: SandtableApi
  beforeEach(() => {
    api = fakeSandtable()
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2027, 0, 1, 14) })
  })
  afterEach(() => void vi.useRealTimers())

  it('names the times as a group, so a screen reader says what they do', async () => {
    show({ state: 'needsYou' })
    await userEvent.click(button('Snooze'))
    const group = await screen.findByRole('group', { name: 'Snooze until' })
    expect(within(group).getAllByRole('menuitem')).toHaveLength(4)
  })

  it.each(['needsYou', 'apiError'] as const)('clears %s in one click', async (state) => {
    show({ state })
    await userEvent.click(button('Clear Needs you'))
    expect(api.sessions.clearNeedsYou).toHaveBeenCalledWith('s1')
  })

  it('snoozes until the time you pick from its arrow', async () => {
    show({ state: 'needsYou' })
    await userEvent.click(button('Snooze'))
    expect(await items()).toEqual([
      'In 1 hour15:00',
      'In 3 hours17:00',
      'Tomorrow morningSat 09:00',
      'Monday morningMon 09:00'
    ])
    await userEvent.click(screen.getByRole('menuitem', { name: /^Tomorrow morning/ }))
    expect(api.sessions.snooze).toHaveBeenCalledWith('s1', new Date(2027, 0, 2, 9).toISOString())
    expect(api.sessions.clearNeedsYou).not.toHaveBeenCalled()
  })

  it('offers the clear and the times from one icon', async () => {
    show({ state: 'needsYou', name: 'Triage' }, true)
    await userEvent.click(button('Clear or snooze Triage'))
    expect((await items()).slice(0, 2)).toEqual(['Clear Needs you', 'In 1 hour15:00'])
    await userEvent.click(screen.getByRole('menuitem', { name: 'Clear Needs you' }))
    expect(api.sessions.clearNeedsYou).toHaveBeenCalledWith('s1')
  })

  it.each([
    [false, 'End snooze'],
    [true, 'End snooze for Triage']
  ])('only ends the snooze of a snoozed session (icon: %s)', async (icon, name) => {
    show({ state: 'idle', snooze, name: 'Triage' }, icon)
    expect(screen.getAllByRole('button')).toEqual([button(name)])
    await userEvent.click(button(name))
    expect(api.sessions.snooze).toHaveBeenCalledWith('s1', null)
  })

  it.each([
    ['at Limit reached', { state: 'limitReached' }],
    ['at Idle', { state: 'idle' }],
    ['at its token cap', { state: 'needsYou', capped: true }]
  ] as const)('offers nothing %s', (_when, over) => {
    show(over)
    expect(screen.queryByRole('button')).toBeNull()
  })
})
