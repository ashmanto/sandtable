import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SandtableApi } from '../../../shared/api'
import {
  fakeSandtable,
  holdSheetExit,
  onPhone,
  linearProject,
  linearTicket,
  project,
  session,
  ticket
} from '../test/fixtures'
import { StartFlow } from './StartFlow'

const web = vi.hoisted(() => ({ on: false }))
vi.mock('@/lib/webTransport', async (load) => ({
  ...(await load<typeof import('@/lib/webTransport')>()),
  isWeb: () => web.on
}))

beforeEach(() => {
  fakeSandtable()
})

afterEach(() => {
  web.on = false
  vi.unstubAllGlobals()
})

const [shop, frontend] = project.repos

describe('StartFlow', () => {
  it('asks for the repo of a ticket with none, then starts in it with the extras', async () => {
    const onStart = vi.fn()
    const t = linearTicket(12)
    render(<StartFlow project={linearProject} ticket={t} onStart={onStart} onClose={vi.fn()} />)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('APP-12')).toBeInTheDocument()
    expect(within(dialog).getByText('Choose the repo the worktree goes in.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Start' })).toBeDisabled()
    expect(within(dialog).queryByRole('button', { name: /^Extra repos/ })).toBeNull()
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Repo for the worktree: Choose a repo' })
    )
    await userEvent.click(screen.getByRole('menuitemradio', { name: frontend.github }))
    expect(
      within(dialog).getByText(`Runs Claude Code in a new worktree of ${frontend.github}.`)
    ).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Extra repos: None' }))
    expect(screen.queryByRole('menuitemcheckbox', { name: frontend.github })).toBeNull()
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: shop.github }))
    await userEvent.keyboard('{Escape}')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start' }))
    expect(onStart).toHaveBeenCalledWith([shop.github], frontend.github, {
      overlap: [],
      ready: false
    })
  })

  it('turns the check into the composer in the same box', async () => {
    vi.mocked(window.sandtable.tickets.checkStart).mockResolvedValue({
      triage: false,
      problems: ['Blocked by #2: Ticket 2'],
      overlap: [],
      ready: false
    })
    render(
      <StartFlow
        project={project}
        ticket={ticket(3)}
        mainRepo={shop}
        onStart={vi.fn()}
        onClose={vi.fn()}
      />
    )
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Start anyway' }))
    expect(screen.getByRole('dialog')).toBe(dialog)
    expect(within(dialog).getByRole('button', { name: 'Extra repos: None' })).toBeInTheDocument()
  })

  it('starts on ⌘↩', async () => {
    const onStart = vi.fn()
    render(
      <StartFlow
        project={project}
        ticket={ticket(3)}
        mainRepo={shop}
        onStart={onStart}
        onClose={vi.fn()}
      />
    )
    await screen.findByRole('dialog')
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}')
    expect(onStart).toHaveBeenCalledWith([], undefined, { overlap: [], ready: false })
  })

  it('drops the repo question once sync fills the ticket repo', async () => {
    const t = linearTicket(12)
    const props = { project: linearProject, onStart: vi.fn(), onClose: vi.fn() }
    const { rerender } = render(<StartFlow {...props} ticket={t} />)
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Repo for the worktree: Choose a repo' })
    )
    await userEvent.click(screen.getByRole('menuitemradio', { name: frontend.github }))
    rerender(<StartFlow {...props} ticket={{ ...t, repo: shop.github }} mainRepo={shop} />)
    expect(within(dialog).queryByRole('button', { name: /^Repo for the worktree/ })).toBeNull()
    expect(within(dialog).getByText(shop.github)).toBeInTheDocument()
    expect(
      within(dialog).getByText(`Runs Claude Code in a new worktree of ${shop.github}.`)
    ).toBeInTheDocument()
  })

  it("pre-checks a session's extra repo even when its main repo left the project", async () => {
    const t = linearTicket(12)
    const s = session(t.key, {
      worktrees: ['/gone-wt.noindex/12-x', `${frontend.path}-wt.noindex/12-x`]
    })
    render(
      <StartFlow
        project={linearProject}
        ticket={t}
        session={s}
        onStart={vi.fn()}
        onClose={vi.fn()}
      />
    )
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Repo for the worktree: Choose a repo' })
    )
    await userEvent.click(screen.getByRole('menuitemradio', { name: shop.github }))
    expect(
      within(dialog).getByRole('button', { name: `Extra repos: ${frontend.github}` })
    ).toBeInTheDocument()
  })

  it("pre-checks the newest session's extra repos", async () => {
    const t = ticket(3)
    const s = session(t.key, {
      worktrees: [`${shop.path}-wt.noindex/3-x`, `${frontend.path}-wt.noindex/3-x`]
    })
    const onStart = vi.fn()
    render(
      <StartFlow
        project={project}
        ticket={t}
        mainRepo={shop}
        session={s}
        onStart={onStart}
        onClose={vi.fn()}
      />
    )
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('#3')).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /^Repo for the worktree/ })).toBeNull()
    expect(
      within(dialog).getByRole('button', { name: `Extra repos: ${frontend.github}` })
    ).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start' }))
    expect(onStart).toHaveBeenCalledWith([frontend.github], undefined, {
      overlap: [],
      ready: false
    })
  })

  it('never starts once Cancel starts closing the phone sheet, even if the check then passes', async () => {
    web.on = true
    onPhone()
    holdSheetExit()
    const api = window.sandtable as SandtableApi
    let recheck: (v: Awaited<ReturnType<SandtableApi['tickets']['checkStart']>>) => void = () => {}
    vi.mocked(api.tickets.checkStart)
      .mockResolvedValueOnce({ triage: true, problems: [], overlap: [], ready: false })
      .mockReturnValueOnce(new Promise((r) => (recheck = r)))
    const onStart = vi.fn()
    const onClose = vi.fn()
    const solo = { ...project, repos: [shop] }
    render(
      <StartFlow
        project={solo}
        ticket={ticket(3)}
        mainRepo={shop}
        onStart={onStart}
        onClose={onClose}
      />
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Apply' }))
    expect(await screen.findByRole('heading', { name: 'Checking #3…' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    const leaving = document.querySelector('[data-slot="start-sheet"]')!
    expect(leaving).toHaveAttribute('data-state', 'closed')
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => recheck({ triage: false, problems: [], overlap: [], ready: false }))
    expect(onStart).not.toHaveBeenCalled()
    await act(async () => {
      leaving.dispatchEvent(Object.assign(new Event('animationend'), { animationName: 'closed' }))
    })
    expect(onClose).toHaveBeenCalledOnce()
    expect(onStart).not.toHaveBeenCalled()
  })

  it('closes without a flushSync warning', async () => {
    web.on = true
    onPhone()
    holdSheetExit()
    const error = vi.spyOn(console, 'error')
    const onClose = vi.fn()
    render(
      <StartFlow
        project={project}
        ticket={ticket(3)}
        mainRepo={shop}
        onStart={vi.fn()}
        onClose={onClose}
      />
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Close' }))
    const leaving = document.querySelector('[data-slot="start-sheet"]')!
    await act(async () => {
      leaving.dispatchEvent(Object.assign(new Event('animationend'), { animationName: 'closed' }))
    })
    expect(onClose).toHaveBeenCalledOnce()
    expect(error).not.toHaveBeenCalledWith(expect.stringContaining('flushSync'), expect.anything())
    expect(error).not.toHaveBeenCalledWith(expect.stringContaining('flushSync'))
  })
})
