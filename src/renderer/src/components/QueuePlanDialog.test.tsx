import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SandtableApi } from '../../../shared/api'
import type { QueuePlan } from '../../../shared/types'
import { fakeSandtable, project } from '../test/fixtures'
import { QueuePlanDialog } from './QueuePlanDialog'

const plan: QueuePlan = {
  tickets: [
    {
      key: 'octo/shop#38',
      number: 38,
      title: 'Store return requests',
      area: 'area: api',
      addArea: false,
      after: []
    },
    {
      key: 'octo/shop#41',
      number: 41,
      title: 'Add a returns page',
      area: 'area: web',
      addArea: true,
      after: [
        { key: 'octo/shop#38', number: 38, title: 'Store return requests', added: true },
        { key: 'octo/shop#30', number: 30, title: 'Old', added: false }
      ]
    }
  ],
  newAreas: [{ name: 'area: web', description: 'The storefront' }],
  reason: 'The page needs the API first.'
}
let api: SandtableApi

const open = (): { onClose: ReturnType<typeof vi.fn> } => {
  const onClose = vi.fn()
  render(<QueuePlanDialog project={project} onClose={onClose} />)
  return { onClose }
}

beforeEach(() => {
  api = fakeSandtable()
})

describe('QueuePlanDialog', () => {
  it('asks Claude for the plan and shows it in build order with what Apply adds', async () => {
    vi.mocked(api.tickets.planQueue).mockResolvedValue(plan)
    open()
    expect(await screen.findByText('Asking Claude to plan the queue…')).toBeInTheDocument()
    const dialog = await screen.findByRole('dialog', {
      name: "Claude's plan for 2 Autopilot tickets"
    })
    expect(api.tickets.planQueue).toHaveBeenCalledWith('p1')
    const rows = within(dialog)
      .getAllByRole('listitem')
      .filter((li) => li.closest('ol'))
    expect(rows.map((r) => r.textContent)).toEqual([
      '1#38Store return requestsarea: api',
      '2#41Add a returns pagearea: web (new)After #38 (new), #30'
    ])
    expect(within(dialog).getByText('area: web — The storefront')).toBeInTheDocument()
    expect(within(dialog).getByText('The page needs the API first.')).toBeInTheDocument()
  })

  it('applies the plan and closes', async () => {
    vi.mocked(api.tickets.planQueue).mockResolvedValue(plan)
    const { onClose } = open()
    await userEvent.click(await screen.findByRole('button', { name: 'Apply' }))
    expect(api.tickets.applyQueuePlan).toHaveBeenCalledWith('p1', plan)
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('keeps Cancel and Escape from closing while Apply writes', async () => {
    vi.mocked(api.tickets.planQueue).mockResolvedValue(plan)
    vi.mocked(api.tickets.applyQueuePlan).mockReturnValue(new Promise(() => undefined))
    const { onClose } = open()
    await userEvent.click(await screen.findByRole('button', { name: 'Apply' }))
    expect(await screen.findByRole('button', { name: 'Applying' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    await userEvent.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('turns Apply off when the plan writes nothing', async () => {
    vi.mocked(api.tickets.planQueue).mockResolvedValue({
      ...plan,
      tickets: [plan.tickets[0]],
      newAreas: []
    })
    open()
    expect(await screen.findByRole('button', { name: 'Apply' })).toBeDisabled()
    expect(
      screen.getByText('Nothing to apply. Every ticket already has its area and links.')
    ).toBeInTheDocument()
  })

  it('shows a failed plan and runs it again', async () => {
    vi.mocked(api.tickets.planQueue)
      .mockRejectedValueOnce(new Error('Claude proposed links that form a cycle: #1 → #2 → #1'))
      .mockResolvedValueOnce(plan)
    open()
    const dialog = await screen.findByRole('dialog', { name: "Couldn't plan the queue" })
    expect(
      within(dialog).getByText('Claude proposed links that form a cycle: #1 → #2 → #1')
    ).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Try again' }))
    expect(
      await screen.findByRole('dialog', { name: "Claude's plan for 2 Autopilot tickets" })
    ).toBeInTheDocument()
    expect(api.tickets.planQueue).toHaveBeenCalledTimes(2)
  })

  it('says when Apply wrote the plan but the board did not refresh', async () => {
    vi.mocked(api.tickets.planQueue).mockResolvedValue(plan)
    vi.mocked(api.tickets.applyQueuePlan).mockRejectedValue(
      new Error("Applied, but couldn't refresh the board: rate limited")
    )
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Apply' }))
    expect(
      await screen.findByRole('dialog', { name: "Couldn't refresh the board" })
    ).toBeInTheDocument()
  })

  it('shows a failed Apply and keeps the dialog open', async () => {
    vi.mocked(api.tickets.planQueue).mockResolvedValue(plan)
    vi.mocked(api.tickets.applyQueuePlan).mockRejectedValue(new Error('GitHub is down'))
    const { onClose } = open()
    await userEvent.click(await screen.findByRole('button', { name: 'Apply' }))
    const dialog = await screen.findByRole('dialog', { name: "Couldn't apply the plan" })
    expect(within(dialog).getByText('GitHub is down')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})
