import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { PairPhone } from './PairPhone'

const COPY = "Enter the code shown in Sandtable's Settings on your Mac."

afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker')
  vi.unstubAllGlobals()
  vi.doUnmock('../lib/webTransport')
  vi.doUnmock('../App')
})

it('shows the pairing screen in place of the app once a call comes back unpaired', async () => {
  let unauthorized = (): void => {}
  vi.resetModules()
  vi.doMock('../lib/webTransport', () => ({
    reachesMac: async () => false,
    webTransport: () => ({
      invoke: async () => undefined,
      send: () => {},
      listen: () => () => {},
      onUnauthorized: (cb: () => void) => void (unauthorized = cb),
      onUnreachable: () => {}
    })
  }))
  vi.doMock('../App', () => ({ default: () => <p>The board</p> }))
  vi.stubGlobal('sandtable', undefined)
  document.body.innerHTML = '<div id="root"></div>'
  await act(() => import('../main'))
  expect(await screen.findByText('The board')).toBeInTheDocument()
  await act(async () => unauthorized())
  expect(screen.getByText(COPY)).toBeInTheDocument()
  expect(screen.queryByText('The board')).not.toBeInTheDocument()
  document.body.innerHTML = ''
})

it('shows the retry screen in place of the app once the Mac is unreachable', async () => {
  let unreachable = (): void => {}
  vi.resetModules()
  vi.doMock('../lib/webTransport', () => ({
    reachesMac: async () => false,
    webTransport: () => ({
      invoke: async () => undefined,
      send: () => {},
      listen: () => () => {},
      onUnauthorized: () => {},
      onUnreachable: (cb: () => void) => void (unreachable = cb)
    })
  }))
  vi.doMock('../App', () => ({ default: () => <p>The board</p> }))
  vi.stubGlobal('sandtable', undefined)
  document.body.innerHTML = '<div id="root"></div>'
  await act(() => import('../main'))
  await act(async () => unreachable())
  expect(screen.getByText("Can't reach your Mac")).toBeInTheDocument()
  document.body.innerHTML = ''
})

const loadWeb = async (
  controller: object | null,
  sandtable?: object
): Promise<{
  worker: EventTarget & { register: ReturnType<typeof vi.fn> }
  reload: () => void
}> => {
  const reload = vi.fn()
  const worker = Object.assign(new EventTarget(), {
    controller,
    register: vi.fn(async () => ({}))
  })
  Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true })
  vi.stubGlobal('location', { ...window.location, reload })
  vi.resetModules()
  vi.doMock('../lib/webTransport', () => ({
    reachesMac: async () => false,
    webTransport: () => ({
      invoke: async () => undefined,
      send: () => {},
      listen: () => () => {},
      onUnauthorized: () => {},
      onUnreachable: () => {}
    })
  }))
  vi.doMock('../App', () => ({ default: () => <p>The board</p> }))
  vi.stubGlobal('sandtable', sandtable)
  document.body.innerHTML = '<div id="root"></div>'
  await act(() => import('../main'))
  document.body.innerHTML = ''
  return { worker, reload }
}

it('registers the service worker in a browser, and reloads once when a new build takes over', async () => {
  const { worker, reload } = await loadWeb({})
  expect(worker.register).toHaveBeenCalledWith('/sw.js')
  worker.dispatchEvent(new Event('controllerchange'))
  worker.dispatchEvent(new Event('controllerchange'))
  expect(reload).toHaveBeenCalledTimes(1)
})

it("doesn't reload when the worker first installs", async () => {
  const { worker, reload } = await loadWeb(null)
  worker.dispatchEvent(new Event('controllerchange'))
  expect(reload).not.toHaveBeenCalled()
})

it("doesn't register the service worker in the Mac's window", async () => {
  const { worker } = await loadWeb({}, {})
  expect(worker.register).not.toHaveBeenCalled()
})

it('pairs with the right code and reloads', async () => {
  const fetchFn = vi.fn(async () => new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', fetchFn)
  const onPaired = vi.fn()
  render(<PairPhone onPaired={onPaired} />)
  const code = screen.getByRole('textbox', { name: 'Code' })
  expect(code).toHaveAttribute('inputmode', 'numeric')
  expect(code).toHaveAttribute('autocomplete', 'one-time-code')
  await userEvent.type(code, '123456')
  await userEvent.click(screen.getByRole('button', { name: 'Pair' }))
  expect(fetchFn).toHaveBeenCalledWith('/pair', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"code":"123456"}'
  })
  await vi.waitFor(() => expect(onPaired).toHaveBeenCalled())
})

it('says so when the code is wrong', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 403 }))
  )
  const onPaired = vi.fn()
  render(<PairPhone onPaired={onPaired} />)
  await userEvent.type(screen.getByRole('textbox', { name: 'Code' }), '000000{Enter}')
  expect(await screen.findByRole('alert')).toHaveTextContent(
    "That code didn't work. Check it, or make a new one on your Mac."
  )
  expect(onPaired).not.toHaveBeenCalled()
})
