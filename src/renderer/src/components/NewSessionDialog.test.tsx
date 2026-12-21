import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SandtableApi } from '../../../shared/api'
import type { SetupProgress } from '../../../shared/types'
import { SETUP_CANCELLED, SETUP_FAILED } from '../../../shared/worktreeSetup'
import { fakeSandtable, holdSheetExit, onPhone, project } from '../test/fixtures'
import { NewSessionDialog } from './NewSessionDialog'

const web = vi.hoisted(() => ({ on: false }))
vi.mock('@/lib/webTransport', async (load) => ({
  ...(await load<typeof import('@/lib/webTransport')>()),
  isWeb: () => web.on
}))

let api: SandtableApi
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const pick = async (chip: string, option: string): Promise<void> => {
  await userEvent.click(screen.getByRole('button', { name: new RegExp(`^${chip}: `) }))
  await userEvent.click(screen.getByRole('menuitemradio', { name: new RegExp(`^${option}`) }))
}

beforeEach(() => {
  api = fakeSandtable()
})

describe('NewSessionDialog', () => {
  it('starts in the main checkout of the only repo without asking for a repo', async () => {
    const one = { ...project, repos: [project.repos[0]] }
    const onCreated = vi.fn()
    const onClose = vi.fn()
    render(
      <NewSessionDialog project={one} onCreated={onCreated} onClose={onClose} onRoutine={vi.fn()} />
    )
    expect(screen.getByRole('heading', { name: 'New session in Shop' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'First message' })).toHaveAttribute(
      'placeholder',
      'What should Claude do first? Leave it empty to type in the terminal.'
    )
    expect(screen.queryByRole('button', { name: /^Repo: / })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Where: Main checkout' }))
    expect(screen.getByRole('menuitemradio', { name: /^Main checkout/ })).toBeChecked()
    expect(
      screen.getByText(
        'Runs in /Users/me/projects/shop, the folder you also work in, so it can change your files there.'
      )
    ).toBeInTheDocument()
    expect(
      screen.getByText('Gets its own branch and worktree, for changing code.')
    ).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(api.sessions.create).toHaveBeenCalledWith(
      'p1',
      'octo/shop',
      false,
      undefined,
      '',
      null,
      expect.stringMatching(UUID),
      undefined,
      null
    )
    expect(onCreated).toHaveBeenCalledWith('a1')
  })

  it('starts in a new worktree of the picked repo', async () => {
    render(
      <NewSessionDialog
        project={project}
        onCreated={vi.fn()}
        onClose={vi.fn()}
        onRoutine={vi.fn()}
      />
    )
    await pick('Repo', 'octo/shop-web')
    expect(screen.getByRole('button', { name: 'Repo: octo/shop-web' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Where: Main checkout' }))
    expect(screen.getByText(/Runs in \/Users\/me\/projects\/shop-web,/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('menuitemradio', { name: /^New worktree/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(api.sessions.create).toHaveBeenCalledWith(
      'p1',
      'octo/shop-web',
      true,
      undefined,
      '',
      null,
      expect.stringMatching(UUID),
      undefined,
      null
    )
  })

  it.each([
    [null, 'sonnet'],
    ['Opus', 'opus'],
    ['Account default', null]
  ] as const)('on a Sonnet project, picking %s starts with model %s', async (name, model) => {
    render(
      <NewSessionDialog
        project={{ ...project, model: 'sonnet' }}
        onCreated={vi.fn()}
        onClose={vi.fn()}
        onRoutine={vi.fn()}
      />
    )
    expect(screen.getByRole('button', { name: 'Model: Sonnet' })).toBeInTheDocument()
    if (name) await pick('Model', name)
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(api.sessions.create).toHaveBeenCalledWith(
      'p1',
      'octo/shop',
      false,
      undefined,
      '',
      model,
      expect.stringMatching(UUID),
      undefined,
      null
    )
  })

  it.each([
    [null, 'high'],
    ['Low', 'low'],
    ['Account default', null]
  ] as const)('on a High project, picking effort %s starts at %s', async (name, effort) => {
    render(
      <NewSessionDialog
        project={{ ...project, effort: 'high' }}
        onCreated={vi.fn()}
        onClose={vi.fn()}
        onRoutine={vi.fn()}
      />
    )
    expect(screen.getByRole('button', { name: 'Effort: High' })).toBeInTheDocument()
    if (name) await pick('Effort', name)
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(vi.mocked(api.sessions.create).mock.calls[0][8]).toBe(effort)
  })

  it('hands Account default effort to Save as routine as no effort', async () => {
    const onRoutine = vi.fn()
    render(
      <NewSessionDialog
        project={{ ...project, effort: 'max' }}
        onCreated={vi.fn()}
        onClose={vi.fn()}
        onRoutine={onRoutine}
      />
    )
    await pick('Effort', 'Account default')
    await userEvent.click(screen.getByRole('button', { name: 'Save as routine' }))
    expect(onRoutine).toHaveBeenCalledWith(
      expect.anything(),
      undefined,
      expect.objectContaining({ effort: null })
    )
  })

  it('passes a typed first message to the session', async () => {
    render(
      <NewSessionDialog
        project={project}
        onCreated={vi.fn()}
        onClose={vi.fn()}
        onRoutine={vi.fn()}
      />
    )
    await userEvent.type(screen.getByRole('textbox', { name: 'First message' }), 'Find the leak')
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(api.sessions.create).toHaveBeenCalledWith(
      'p1',
      'octo/shop',
      false,
      undefined,
      'Find the leak',
      null,
      expect.stringMatching(UUID),
      undefined,
      null
    )
  })

  it('hands its values to the routine editor with Save as routine', async () => {
    const onRoutine = vi.fn()
    const onClose = vi.fn()
    render(
      <NewSessionDialog
        project={project}
        onCreated={vi.fn()}
        onClose={onClose}
        onRoutine={onRoutine}
      />
    )
    await pick('Repo', 'octo/shop-web')
    await pick('Where', 'New worktree')
    await userEvent.type(screen.getByRole('textbox', { name: 'First message' }), 'Nightly check')
    await pick('Model', 'Haiku')
    await userEvent.click(screen.getByRole('button', { name: 'Save as routine' }))
    expect(onRoutine).toHaveBeenCalledWith(project, undefined, {
      repo: 'octo/shop-web',
      worktree: true,
      message: 'Nightly check',
      model: 'haiku',
      effort: null
    })
    expect(onClose).toHaveBeenCalled()
    expect(api.sessions.create).not.toHaveBeenCalled()
  })

  it('hands Account default to Save as routine as no model', async () => {
    const onRoutine = vi.fn()
    render(
      <NewSessionDialog
        project={{ ...project, model: 'opus' }}
        onCreated={vi.fn()}
        onClose={vi.fn()}
        onRoutine={onRoutine}
      />
    )
    await pick('Model', 'Account default')
    await userEvent.click(screen.getByRole('button', { name: 'Save as routine' }))
    expect(onRoutine).toHaveBeenCalledWith(
      expect.anything(),
      undefined,
      expect.objectContaining({ model: null })
    )
  })

  it('starts on ⌘↩ and shows the shortcut next to Start', async () => {
    render(
      <NewSessionDialog
        project={project}
        onCreated={vi.fn()}
        onClose={vi.fn()}
        onRoutine={vi.fn()}
      />
    )
    expect(screen.getByRole('button', { name: 'Start' })).toHaveTextContent('Start⌘↩')
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    await userEvent.type(
      screen.getByRole('textbox', { name: 'First message' }),
      'Go{Meta>}{Enter}{/Meta}'
    )
    expect(api.sessions.create).toHaveBeenCalledWith(
      'p1',
      'octo/shop',
      false,
      undefined,
      'Go',
      null,
      expect.stringMatching(UUID),
      undefined,
      null
    )
  })

  it('closes on a second Escape after the first closes a chip menu', async () => {
    const onClose = vi.fn()
    render(
      <NewSessionDialog
        project={project}
        onCreated={vi.fn()}
        onClose={onClose}
        onRoutine={vi.fn()}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: 'Where: Main checkout' }))
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalled()
  })

  it('picks a highlighted menu item on ⌘↩ without starting', async () => {
    render(
      <NewSessionDialog
        project={project}
        onCreated={vi.fn()}
        onClose={vi.fn()}
        onRoutine={vi.fn()}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: 'Repo: octo/shop' }))
    await userEvent.keyboard('{ArrowDown}{ArrowDown}')
    expect(screen.getByRole('menuitemradio', { name: 'octo/shop-web' })).toHaveFocus()
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}')
    expect(screen.getByRole('button', { name: 'Repo: octo/shop-web' })).toBeInTheDocument()
    expect(api.sessions.create).not.toHaveBeenCalled()
  })

  it('keeps a failure in the dialog', async () => {
    let fail: (err: Error) => void = () => {}
    vi.mocked(api.sessions.create).mockReturnValue(new Promise((_, reject) => (fail = reject)))
    const onCreated = vi.fn()
    render(
      <NewSessionDialog
        project={project}
        onCreated={onCreated}
        onClose={vi.fn()}
        onRoutine={vi.fn()}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(screen.getByRole('button', { name: 'Starting' })).toBeDisabled()
    fail(new Error('Repo not in this project'))
    expect(await screen.findByText("Couldn't start: Repo not in this project")).toBeInTheDocument()
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('cannot be closed while starting', async () => {
    let finish: (id: string) => void = () => {}
    vi.mocked(api.sessions.create).mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const onClose = vi.fn()
    render(
      <NewSessionDialog
        project={project}
        onCreated={vi.fn()}
        onClose={onClose}
        onRoutine={vi.fn()}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    finish('a1')
  })

  describe('worktree setup', () => {
    let push: (target: string, p: SetupProgress | null) => void = () => {}
    const failed: SetupProgress = {
      repo: 'octo/shop',
      state: 'failed',
      notes: [],
      lines: [],
      error: 'npm install exited with code 1',
      startedAt: new Date().toISOString()
    }
    const startFailing = async (
      onClose = vi.fn()
    ): Promise<{ setupId: string; onCreated: ReturnType<typeof vi.fn> }> => {
      vi.mocked(api.setup.onProgress).mockImplementation((cb) => {
        push = cb
        return () => {}
      })
      let fail: (err: Error) => void = () => {}
      vi.mocked(api.sessions.create).mockReturnValueOnce(
        new Promise((_, reject) => (fail = reject))
      )
      const onCreated = vi.fn()
      render(
        <NewSessionDialog
          project={project}
          onCreated={onCreated}
          onClose={onClose}
          onRoutine={vi.fn()}
        />
      )
      await pick('Where', 'New worktree')
      await userEvent.click(screen.getByRole('button', { name: 'Start' }))
      const setupId = vi.mocked(api.sessions.create).mock.calls[0][6] as string
      act(() => push(setupId, { ...failed, state: 'running' }))
      expect(screen.getByRole('status')).toHaveTextContent('Copying files into the worktree')
      act(() => push(setupId, failed))
      await act(async () => fail(new Error(`${SETUP_FAILED}: npm install exited with code 1`)))
      return { setupId, onCreated }
    }

    it('shows the failed setup, and Start anyway starts again without setup', async () => {
      const { setupId, onCreated } = await startFailing()
      expect(setupId).toMatch(UUID)
      expect(screen.getByText('Setup failed: npm install exited with code 1')).toBeInTheDocument()
      expect(screen.queryByText(/Couldn't start/)).toBeNull()
      await pick('Repo', 'octo/shop-web')
      let finish: (id: string) => void = () => undefined
      vi.mocked(api.sessions.create).mockReturnValueOnce(new Promise((r) => (finish = r)))
      await userEvent.click(screen.getByRole('button', { name: 'Start anyway' }))
      expect(screen.queryByRole('button', { name: 'Start anyway' })).toBeNull()
      expect(screen.queryByText(/Setup failed/)).toBeNull()
      expect(api.sessions.create).toHaveBeenCalledTimes(2)
      finish('a1')
      expect(api.sessions.create).toHaveBeenLastCalledWith(
        'p1',
        'octo/shop',
        true,
        undefined,
        '',
        null,
        setupId,
        false,
        null
      )
      await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith('a1'))
    })

    it('Cancel cancels the setup and goes back to the form', async () => {
      const { setupId } = await startFailing()
      await userEvent.click(screen.getAllByRole('button', { name: 'Cancel' })[0])
      expect(api.setup.cancel).toHaveBeenCalledWith(setupId)
      act(() => push(setupId, null))
      expect(screen.queryByText(/Setup failed/)).toBeNull()
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

    it("shows why Cancel couldn't cancel the setup", async () => {
      await startFailing()
      vi.mocked(api.setup.cancel).mockRejectedValueOnce(new Error('main is gone'))
      await userEvent.click(screen.getAllByRole('button', { name: 'Cancel' })[0])
      expect(await screen.findByText("Couldn't cancel the setup: main is gone")).toBeInTheDocument()
    })

    it('closing the dialog after a failure cancels the setup', async () => {
      const onClose = vi.fn()
      const { setupId } = await startFailing(onClose)
      await userEvent.keyboard('{Escape}')
      expect(api.setup.cancel).toHaveBeenCalledWith(setupId)
      expect(onClose).toHaveBeenCalled()
    })

    it('closing the dialog after Start anyway fails cancels the setup', async () => {
      const onClose = vi.fn()
      const { setupId } = await startFailing(onClose)
      vi.mocked(api.sessions.create).mockRejectedValueOnce(new Error('tmux died'))
      await userEvent.click(screen.getByRole('button', { name: 'Start anyway' }))
      expect(await screen.findByText("Couldn't start: tmux died")).toBeInTheDocument()
      await userEvent.keyboard('{Escape}')
      expect(api.setup.cancel).toHaveBeenCalledWith(setupId)
      expect(onClose).toHaveBeenCalled()
    })

    it('keeps Start off until Cancel finishes', async () => {
      await startFailing()
      let done = (): void => undefined
      vi.mocked(api.setup.cancel).mockReturnValueOnce(new Promise<void>((r) => (done = r)))
      await userEvent.click(screen.getAllByRole('button', { name: 'Cancel' })[0])
      expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
      await act(async () => done())
      expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
    })

    it('shows nothing when the setup is cancelled', async () => {
      vi.mocked(api.sessions.create).mockRejectedValueOnce(new Error(SETUP_CANCELLED))
      render(
        <NewSessionDialog
          project={project}
          onCreated={vi.fn()}
          onClose={vi.fn()}
          onRoutine={vi.fn()}
        />
      )
      await userEvent.click(screen.getByRole('button', { name: 'Start' }))
      expect(await screen.findByRole('button', { name: 'Start' })).toBeEnabled()
      expect(screen.queryByText(/Couldn't start/)).toBeNull()
    })
  })
})

describe('NewSessionDialog on a phone', () => {
  beforeEach(() => {
    onPhone()
    web.on = true
  })
  afterEach(() => {
    web.on = false
    vi.unstubAllGlobals()
  })

  it('drops Cancel and the shortcut hint, and makes the footer buttons 44 px tall', () => {
    render(
      <NewSessionDialog
        project={project}
        onCreated={vi.fn()}
        onClose={vi.fn()}
        onRoutine={vi.fn()}
      />
    )
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
    const start = screen.getByRole('button', { name: 'Start' })
    expect(start).toHaveTextContent(/^Start$/)
    expect(start).toHaveClass('h-11')
    expect(screen.getByRole('button', { name: 'Save as routine' })).toHaveClass('h-11')
  })

  it('picks a model from a sheet', async () => {
    render(
      <NewSessionDialog
        project={project}
        onCreated={vi.fn()}
        onClose={vi.fn()}
        onRoutine={vi.fn()}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: 'Model: Account default' }))
    await userEvent.click(screen.getByRole('button', { name: 'Opus' }))
    expect(screen.getByRole('button', { name: 'Model: Opus' })).toBeInTheDocument()
  })

  it('picks a sheet row on ⌘↩ without starting', async () => {
    render(
      <NewSessionDialog
        project={project}
        onCreated={vi.fn()}
        onClose={vi.fn()}
        onRoutine={vi.fn()}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: 'Model: Account default' }))
    screen.getByRole('button', { name: 'Opus' }).focus()
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}')
    expect(api.sessions.create).not.toHaveBeenCalled()
  })

  it('takes no Start once Close starts sliding it out', async () => {
    holdSheetExit()
    render(
      <NewSessionDialog
        project={project}
        onCreated={vi.fn()}
        onClose={vi.fn()}
        onRoutine={vi.fn()}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    const leaving = document.querySelector('[data-slot="start-sheet"]')!
    expect(leaving).toHaveAttribute('data-state', 'closed')
    expect(leaving).toHaveClass('data-[state=closed]:pointer-events-none')
    fireEvent.keyDown(leaving, { key: 'Enter', metaKey: true })
    expect(api.sessions.create).not.toHaveBeenCalled()
  })
})
