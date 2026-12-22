import { act, render, screen, waitFor, within } from '@testing-library/react'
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
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'standalone')
  Reflect.deleteProperty(navigator, 'serviceWorker')
})

const homeScreen = (
  permission: NotificationPermission,
  asked: NotificationPermission = permission,
  subscribed = false
): Record<'register' | 'subscribe' | 'unsubscribe', ReturnType<typeof vi.fn>> => {
  let current: object | null = null
  const unsubscribe = vi.fn(async () => {
    current = null
    return true
  })
  const register = vi.fn(async () => ({}))
  const subscribe = vi.fn(async () => (current = { toJSON: () => sub, unsubscribe }))
  if (subscribed) current = { toJSON: () => sub, unsubscribe }
  const getSubscription = async (): Promise<object | null> => current
  Object.defineProperty(navigator, 'standalone', { value: true, configurable: true })
  Object.defineProperty(navigator, 'serviceWorker', {
    value: { register, ready: Promise.resolve({ pushManager: { subscribe, getSubscription } }) },
    configurable: true
  })
  vi.stubGlobal('Notification', { permission, requestPermission: vi.fn(async () => asked) })
  vi.stubGlobal('PushManager', class {})
  return { register, subscribe, unsubscribe }
}
const sub = { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'BA', auth: 'AA' } }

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

  it('on the phone outside the Home Screen, asks to add Sandtable to it before notifications', async () => {
    web.on = true
    fakeSandtable()
    render(<PhoneAccess />)
    expect(await screen.findByText('Add Sandtable to your Home Screen first')).toBeInTheDocument()
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it('on the Home Screen, turning notifications on asks to notify, subscribes with the push key, and hands the subscription to the Mac', async () => {
    web.on = true
    const api = fakeSandtable()
    const { register, subscribe } = homeScreen('default', 'granted')
    vi.mocked(api.phone.pushKey).mockResolvedValue('BAEC')
    render(<PhoneAccess />)
    const toggle = await screen.findByRole('switch', { name: 'Notifications' })
    expect(toggle).not.toBeChecked()
    await userEvent.click(toggle)
    expect(register).toHaveBeenCalledWith('/sw.js')
    expect(subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: new Uint8Array([4, 1, 2])
    })
    expect(api.phone.subscribe).toHaveBeenCalledWith(sub)
    expect(toggle).toBeChecked()
  })

  it('turns notifications off on the phone, and they stay off when Settings opens again', async () => {
    web.on = true
    const api = fakeSandtable()
    const { subscribe, unsubscribe } = homeScreen('granted', 'granted', true)
    const { unmount } = render(<PhoneAccess />)
    const toggle = await screen.findByRole('switch', { name: 'Notifications' })
    await waitFor(() => expect(toggle).toBeChecked())
    await userEvent.click(toggle)
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(toggle).not.toBeChecked()
    unmount()
    vi.mocked(api.phone.subscribe).mockClear()
    render(<PhoneAccess />)
    await act(async () => {})
    expect(screen.getByRole('switch', { name: 'Notifications' })).not.toBeChecked()
    expect(subscribe).not.toHaveBeenCalled()
    expect(api.phone.subscribe).not.toHaveBeenCalled()
  })

  it('stays on with the reason when turning notifications off fails', async () => {
    web.on = true
    fakeSandtable()
    const { unsubscribe } = homeScreen('granted', 'granted', true)
    unsubscribe.mockRejectedValue(new Error('push is unavailable'))
    render(<PhoneAccess />)
    const toggle = await screen.findByRole('switch', { name: 'Notifications' })
    await waitFor(() => expect(toggle).toBeChecked())
    await userEvent.click(toggle)
    expect(await screen.findByRole('alert')).toHaveTextContent('push is unavailable')
    expect(toggle).toBeChecked()
  })

  it("drops the phone's subscription when the Mac can't save it", async () => {
    web.on = true
    const api = fakeSandtable()
    const { unsubscribe } = homeScreen('default', 'granted')
    vi.mocked(api.phone.pushKey).mockResolvedValue('BAEC')
    vi.mocked(api.phone.subscribe).mockRejectedValue(new Error('connection lost'))
    render(<PhoneAccess />)
    const toggle = await screen.findByRole('switch', { name: 'Notifications' })
    await userEvent.click(toggle)
    expect(await screen.findByRole('alert')).toHaveTextContent('connection lost')
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(toggle).not.toBeChecked()
  })

  it('says how to allow notifications when the phone refuses them', async () => {
    web.on = true
    const api = fakeSandtable()
    homeScreen('default', 'denied')
    render(<PhoneAccess />)
    await userEvent.click(await screen.findByRole('switch', { name: 'Notifications' }))
    expect(await screen.findByText(/Allow notifications for Sandtable/)).toBeInTheDocument()
    expect(api.phone.subscribe).not.toHaveBeenCalled()
  })

  it('hands the subscription to the Mac again when notifications are already on', async () => {
    web.on = true
    const api = fakeSandtable()
    homeScreen('granted', 'granted', true)
    render(<PhoneAccess />)
    const toggle = await screen.findByRole('switch', { name: 'Notifications' })
    await waitFor(() => expect(toggle).toBeChecked())
    expect(api.phone.subscribe).toHaveBeenCalledWith(sub)
  })

  it('says which iOS notifications need instead of failing on an older one', async () => {
    web.on = true
    const api = fakeSandtable()
    Object.defineProperty(navigator, 'standalone', { value: true, configurable: true })
    render(<PhoneAccess />)
    await userEvent.click(await screen.findByRole('switch', { name: 'Notifications' }))
    expect(await screen.findByText('Notifications need iOS 16.4 or later.')).toBeInTheDocument()
    expect(api.phone.subscribe).not.toHaveBeenCalled()
  })

  it.each([
    ['Stopped', 'Open Tailscale and connect.'],
    ['NeedsMachineAuth', 'Approve this Mac in the Tailscale admin console, under Machines.'],
    ['NeedsLogin', 'Open Tailscale and sign in.']
  ])('says what Tailscale needs when it is %s', async (state, text) => {
    const api = fakeSandtable()
    vi.mocked(api.phone.status).mockResolvedValue(status({ installed: true, state }))
    render(<PhoneAccess />)
    expect(await screen.findByText(text)).toBeInTheDocument()
  })

  it('shows a failure to stop publishing after Phone access is off', async () => {
    const api = fakeSandtable()
    vi.mocked(api.phone.status).mockResolvedValue(
      status(READY, { on: false, serveError: 'permission denied' })
    )
    render(<PhoneAccess />)
    expect(await screen.findByText('permission denied')).toBeInTheDocument()
  })

  it('has no Notifications row on the Mac', async () => {
    fakeSandtable()
    render(<PhoneAccess />)
    await screen.findByRole('switch')
    expect(screen.queryByText('Notifications')).toBeNull()
  })
})
