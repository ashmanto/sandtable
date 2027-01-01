import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SandtableApi } from '../../../shared/api'
import { fakeSandtable, project, session } from '../test/fixtures'
import { LimitToggle } from './LimitToggle'

let api: SandtableApi

beforeEach(() => {
  api = fakeSandtable()
})

const toggle = (): HTMLElement =>
  screen.getByRole('switch', { name: 'Continue after limit resets' })
const s = session('octo/shop#1')

describe('LimitToggle', () => {
  it('is off by default, and turns on for the session', async () => {
    render(<LimitToggle session={s} project={project} />)
    expect(toggle()).not.toBeChecked()
    expect(toggle()).toHaveAccessibleDescription('Ask Claude to continue 2 minutes after the reset')
    await userEvent.click(toggle())
    expect(api.sessions.setContinueAfterLimit).toHaveBeenCalledWith(s.id, true)
  })

  it('is on when the project turns it on, and turns off for the session', async () => {
    render(<LimitToggle session={s} project={{ ...project, continueAfterLimit: true }} />)
    expect(toggle()).toBeChecked()
    await userEvent.click(toggle())
    expect(api.sessions.setContinueAfterLimit).toHaveBeenCalledWith(s.id, false)
  })

  it("follows the session's own choice over the project's", () => {
    render(
      <LimitToggle
        session={{ ...s, continueAfterLimit: false }}
        project={{ ...project, continueAfterLimit: true }}
      />
    )
    expect(toggle()).not.toBeChecked()
  })

  it('is on and disabled for a ticket session in an Autopilot project', () => {
    render(
      <LimitToggle
        session={{ ...s, continueAfterLimit: false }}
        project={{ ...project, autopilot: true }}
      />
    )
    expect(toggle()).toBeChecked()
    expect(toggle()).toBeDisabled()
    expect(toggle()).toHaveAccessibleDescription('Autopilot continues this session')
  })

  it('stays yours on a session without a ticket in an Autopilot project', () => {
    render(
      <LimitToggle
        session={{ ...s, ticketKey: undefined }}
        project={{ ...project, autopilot: true }}
      />
    )
    expect(toggle()).not.toBeChecked()
    expect(toggle()).toBeEnabled()
  })

  it("shows why it couldn't save, and keeps its value", async () => {
    vi.mocked(api.sessions.setContinueAfterLimit).mockRejectedValue(new Error('disk full'))
    render(<LimitToggle session={s} project={project} />)
    await userEvent.click(toggle())
    expect(await screen.findByRole('alert')).toHaveTextContent('disk full')
    expect(toggle()).not.toBeChecked()
  })
})
