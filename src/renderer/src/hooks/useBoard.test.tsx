import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BoardView } from '../../../shared/api'
import { saveBoard } from '@/lib/savedBoard'
import { boardView, fakeSandtable, ticket } from '../test/fixtures'
import { useStartFailure } from './startFlow'
import { useBoard } from './useBoard'

const web = vi.hoisted(() => ({ on: false }))
vi.mock('@/lib/webTransport', async (load) => ({
  ...(await load<typeof import('@/lib/webTransport')>()),
  isWeb: () => web.on
}))

let state: DocumentVisibilityState
beforeEach(() => {
  window.sandtable = fakeSandtable()
  localStorage.clear()
  state = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state)
})

it('tells the main process which project is open and whether the window shows', () => {
  const { rerender } = renderHook(({ id }) => useBoard(id), { initialProps: { id: 'p1' } })
  rerender({ id: 'p2' })
  state = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  expect(vi.mocked(window.sandtable.board.watch).mock.calls).toEqual([
    ['p1', true],
    ['p2', true],
    ['p2', false]
  ])
})

it("hands the project's saved start failures to the cards", async () => {
  const failure = {
    kind: 'ticket' as const,
    name: 'Dark mode toggle',
    ticketKey: 'octo/shop#1',
    at: '2026-10-24T10:00:00.000Z',
    reason: 'tmux broke',
    repo: null
  }
  vi.mocked(window.sandtable.board.get).mockResolvedValue(
    boardView({ couldntStart: { p1: [failure] } })
  )
  renderHook(() => useBoard('p1'))
  const { result } = renderHook(() => useStartFailure('p1', 'octo/shop#1'))
  await vi.waitFor(() => expect(result.current).toEqual({ reason: 'tmux broke', repo: null }))
})

describe('on a phone', () => {
  const stored = boardView({ tickets: [ticket(1)] })
  const fresh = boardView({ tickets: [ticket(2)] })
  let answer: (view: BoardView) => void = () => {}
  beforeEach(() => {
    web.on = true
    vi.mocked(window.sandtable.board.get).mockReturnValue(new Promise((r) => (answer = r)))
  })
  afterEach(() => {
    web.on = false
  })

  it('shows the last board it loaded until the new one arrives', async () => {
    saveBoard('p1', stored)
    const { result } = renderHook(() => useBoard('p1'))
    expect(result.current.view).toEqual(stored)
    answer(fresh)
    await vi.waitFor(() => expect(result.current.view).toEqual(fresh))
    const { result: next } = renderHook(() => useBoard('p1'))
    expect(next.current.view).toEqual(fresh)
  })

  it('ignores a board stored by another build', () => {
    localStorage.setItem('board:p1', JSON.stringify({ build: 'older', view: stored }))
    const { result } = renderHook(() => useBoard('p1'))
    expect(result.current.view).toBeNull()
  })

  it("doesn't show one project's board for another", () => {
    saveBoard('p1', stored)
    const { result, rerender } = renderHook(({ id }) => useBoard(id), {
      initialProps: { id: 'p1' }
    })
    rerender({ id: 'p2' })
    expect(result.current.view).toBeNull()
  })

  it('ignores a stored board it cannot read', async () => {
    localStorage.setItem('board:p1', '{not json')
    const { result } = renderHook(() => useBoard('p1'))
    expect(result.current.view).toBeNull()
    answer(fresh)
    await vi.waitFor(() => expect(result.current.view).toEqual(fresh))
  })

  it('still shows the new board when storage is full', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    const { result } = renderHook(() => useBoard('p1'))
    answer(fresh)
    await vi.waitFor(() => expect(result.current.view).toEqual(fresh))
    vi.mocked(Storage.prototype.setItem).mockRestore()
  })
})

it("doesn't store boards in the window", async () => {
  vi.mocked(window.sandtable.board.get).mockResolvedValue(boardView())
  localStorage.setItem('board:p1', JSON.stringify(boardView({ tickets: [ticket(1)] })))
  const { result } = renderHook(() => useBoard('p1'))
  expect(result.current.view).toBeNull()
  await vi.waitFor(() => expect(result.current.view).toEqual(boardView()))
  expect(JSON.parse(localStorage.getItem('board:p1') ?? '').tickets).toHaveLength(1)
})
