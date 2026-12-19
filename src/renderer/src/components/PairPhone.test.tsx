import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { PairPhone } from './PairPhone'

const COPY = "Enter the code shown in Sandtable's Settings on your Mac."

afterEach(() => {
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
