import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const vv = Object.assign(new EventTarget(), { height: 0, offsetTop: 0, scale: 1 })
const field = document.createElement('textarea')

/** A home-screen app: the page and the visible area always have the same height. */
const page = (height: number, width = 393): void =>
  act(() => {
    vi.stubGlobal('innerHeight', height)
    vi.stubGlobal('innerWidth', width)
    vv.height = height
    vv.dispatchEvent(new Event('resize'))
  })
const open = async (): Promise<() => { height: number; keyboard: boolean }> => {
  vi.resetModules()
  const { useVisibleArea } = await import('./useVisibleArea')
  const { result } = renderHook(() => useVisibleArea(true))
  return () => ({ height: result.current!.height, keyboard: result.current!.keyboard })
}

describe('useVisibleArea in a home-screen app', () => {
  beforeEach(() => {
    localStorage.clear()
    Object.assign(vv, { height: 852, offsetTop: 0, scale: 1 })
    vi.stubGlobal('visualViewport', vv)
    vi.stubGlobal('innerHeight', 852)
    vi.stubGlobal('innerWidth', 393)
    vi.stubGlobal('scrollTo', vi.fn())
    document.body.append(field)
  })
  afterEach(() => {
    act(() => field.blur())
    field.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('sees a keyboard that shrinks the whole page', async () => {
    const area = await open()
    expect(area().keyboard).toBe(false)
    act(() => field.focus())
    expect(area().keyboard).toBe(false)
    page(456)
    expect(area()).toEqual({ height: 456, keyboard: true })
    page(852)
    expect(area().keyboard).toBe(false)
  })

  it('sees no keyboard on a page that stays short after the field loses focus', async () => {
    vi.useFakeTimers()
    const area = await open()
    act(() => field.focus())
    page(456)
    act(() => field.blur())
    expect(area().keyboard).toBe(true)
    page(790)
    act(() => void vi.advanceTimersByTime(300))
    expect(area().keyboard).toBe(false)
  })

  it('uses the keyboard height it saw before when iOS reports only the bar after a rotation', async () => {
    await open()
    act(() => field.focus())
    page(456)
    page(852)
    act(() => field.blur())
    const area = await open()
    page(393, 852)
    page(852)
    act(() => field.focus())
    page(784)
    expect(area()).toEqual({ height: 456, keyboard: true })
    page(482)
    expect(area()).toEqual({ height: 456, keyboard: true })
    page(852)
    expect(area()).toEqual({ height: 852, keyboard: false })
  })

  it('trusts a short bar when the phone was not rotated', async () => {
    const area = await open()
    act(() => field.focus())
    page(456)
    page(784)
    expect(area()).toEqual({ height: 784, keyboard: true })
  })

  it('undoes the scroll iOS makes to show the field, but not while zoomed', async () => {
    await open()
    act(() => field.focus())
    page(456)
    expect(scrollTo).not.toHaveBeenCalled()
    vi.stubGlobal('scrollY', 511)
    page(456)
    expect(scrollTo).toHaveBeenCalledWith(0, 0)
    vi.mocked(scrollTo).mockClear()
    vv.scale = 2
    page(456)
    expect(scrollTo).not.toHaveBeenCalled()
  })
})
