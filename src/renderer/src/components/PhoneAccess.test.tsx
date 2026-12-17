import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PhoneStatus, TailscaleState } from '../../../shared/types'
import { fakeSandtable } from '../test/fixtures'
import { PhoneAccess } from './PhoneAccess'

const web = vi.hoisted(() => ({ on: false }))
vi.mock('@/lib/webTransport', () => ({ isWeb: () => web.on }))

const READY: TailscaleState = {
  installed: true,
  signedIn: true,
  https: true,
  host: 'mac.tail.ts.net'
}
const status = (
  tailscale: Partial<TailscaleState>,
  rest: Partial<PhoneStatus> = {}
): PhoneStatus => ({
  on: true,
  tailscale: { installed: false, signedIn: false, https: false, ...tailscale },
  ...rest
})
const device = { id: 'd1', name: 'iPhone', pairedAt: '2026-12-01T09:00:00.000Z' }

afterEach(() => {
  web.on = false
  vi.useRealTimers()
})

describe('PhoneAccess', () => {
  it('turns phone access on from its switch row', async () => {
    const api = fakeSandtable()
    render(<PhoneAccess />)
    const toggle = await screen.findByRole('switch', { name: 'Use Sandtable from your phone' })
    expect(toggle).not.toBeChecked()
    vi.mocked(api.phone.status).mockResolvedValue(status({}))
    await userEvent.click(toggle)
    expect(api.phone.setOn).toHaveBeenCalledWith(true)
    expect(toggle).toBeChecked()
  })

  it('shows how to install Tailscale when it is missing, and checks again', async () => {
    const api = fakeSandtable()
    vi.mocked(api.phone.status).mockResolvedValue(status({}))
    render(<PhoneAccess />)
    expect(await screen.findByText('brew install --cask tailscale')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument()
    expect(screen.queryByText('Open Tailscale and sign in.')).toBeNull()
    vi.mocked(api.phone.status).mockResolvedValue(status({ installed: true }))
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(api.phone.setOn).toHaveBeenCalledWith(true)
    expect(await screen.findByText('Open Tailscale and sign in.')).toBeInTheDocument()
    expect(screen.queryByText('brew install --cask tailscale')).toBeNull()
  })

  it('names HTTPS certificates when they are off, with a link to the admin console', async () => {
    const api = fakeSandtable()
    vi.mocked(api.phone.status).mockResolvedValue(status({ installed: true, signedIn: true }))
    render(<PhoneAccess />)
    const link = await screen.findByRole('link', { name: 'Tailscale admin console' })
    expect(link).toHaveAttribute('href', 'https://login.tailscale.com/admin/dns')
    expect(link.closest('p')).toHaveTextContent(
      'Turn on MagicDNS and HTTPS Certificates in the Tailscale admin console, under DNS'
    )
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument()
  })

  it("says when Tailscale is ready but the address isn't published yet", async () => {
    const api = fakeSandtable()
    vi.mocked(api.phone.status).mockResolvedValue(status(READY))
    render(<PhoneAccess />)
    expect(
      await screen.findByText('Tailscale is ready. Click Check again to publish the address.')
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument()
  })

  it('lists paired phones while the status still loads, or after it fails', async () => {
    const api = fakeSandtable()
    vi.mocked(api.phone.status).mockReturnValue(new Promise(() => {}))
    vi.mocked(api.phone.devices).mockResolvedValue([device])
    const { unmount } = render(<PhoneAccess />)
    expect(await screen.findByRole('group', { name: 'iPhone' })).toBeInTheDocument()
    unmount()
    vi.mocked(api.phone.status).mockRejectedValue(new Error('Tailscale timed out'))
    render(<PhoneAccess />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Tailscale timed out')
    expect(screen.getByRole('group', { name: 'iPhone' })).toBeInTheDocument()
  })

  it('shows what tailscale serve said when it fails', async () => {
    const api = fakeSandtable()
    vi.mocked(api.phone.status).mockResolvedValue(status(READY, { serveError: 'Serve is off' }))
    render(<PhoneAccess />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Serve is off')
    expect(screen.queryByRole('button', { name: 'Pair a phone' })).toBeNull()
  })

  it('shows the address when ready, and pairs a phone with a code', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 17, 14, 22) })
    const api = fakeSandtable()
    const address = 'https://mac.tail.ts.net:8443'
    vi.mocked(api.phone.status).mockResolvedValue(status(READY, { address }))
    vi.mocked(api.phone.newCode).mockResolvedValue({
      code: '482913',
      expiresAt: new Date(2026, 11, 17, 14, 32).toISOString()
    })
    render(<PhoneAccess />)
    expect(await screen.findByText(address)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Pair a phone' }))
    expect(await screen.findByText('482913')).toBeInTheDocument()
    expect(screen.getByText('Expires at 14:32')).toBeInTheDocument()
  })

  it('hides the code once a new phone pairs, or when it expires', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    const api = fakeSandtable()
    vi.mocked(api.phone.status).mockResolvedValue(status(READY, { address: 'https://m:8443' }))
    vi.mocked(api.phone.newCode).mockResolvedValue({
      code: '482913',
      expiresAt: new Date(Date.now() + 600_000).toISOString()
    })
    render(<PhoneAccess />)
    await act(async () => {})
    await act(async () => screen.getByRole('button', { name: 'Pair a phone' }).click())
    expect(screen.getByText('482913')).toBeInTheDocument()
    await act(() => vi.advanceTimersByTimeAsync(3000))
    expect(screen.getByText('482913')).toBeInTheDocument()
    vi.mocked(api.phone.devices).mockResolvedValue([device])
    await act(() => vi.advanceTimersByTimeAsync(3000))
    expect(screen.queryByText('482913')).toBeNull()
    expect(screen.getByRole('group', { name: 'iPhone' })).toBeInTheDocument()

    await act(async () => screen.getByRole('button', { name: 'Pair a phone' }).click())
    expect(screen.getByText('482913')).toBeInTheDocument()
    await act(() => vi.advanceTimersByTimeAsync(600_000))
    expect(screen.queryByText('482913')).toBeNull()
    const calls = vi.mocked(api.phone.devices).mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(9000))
    expect(api.phone.devices).toHaveBeenCalledTimes(calls)
  })

  it('lists each paired phone with when it was last seen, and removes one', async () => {
    const api = fakeSandtable()
    const seen = '2026-12-16T18:05:00.000Z'
    vi.mocked(api.phone.devices).mockResolvedValue([{ ...device, lastSeen: seen }])
    render(<PhoneAccess />)
    const row = await screen.findByRole('group', { name: 'iPhone' })
    expect(row).toHaveTextContent(/Last seen Dec 16, \d\d:05/)
    vi.mocked(api.phone.devices).mockResolvedValue([])
    await userEvent.click(within(row).getByRole('button', { name: 'Remove iPhone' }))
    expect(api.phone.removeDevice).toHaveBeenCalledWith('d1')
    expect(screen.queryByRole('group', { name: 'iPhone' })).toBeNull()
  })

  it('on the phone, lists paired phones only, without the Mac-only calls', async () => {
    web.on = true
    const api = fakeSandtable()
    vi.mocked(api.phone.devices).mockResolvedValue([device])
    render(<PhoneAccess />)
    const row = await screen.findByRole('group', { name: 'iPhone' })
    expect(within(row).getByRole('button', { name: 'Remove iPhone' })).toBeInTheDocument()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Pair a phone' })).toBeNull()
    expect(api.phone.status).not.toHaveBeenCalled()
    expect(api.phone.setOn).not.toHaveBeenCalled()
    expect(api.phone.newCode).not.toHaveBeenCalled()
  })
})
