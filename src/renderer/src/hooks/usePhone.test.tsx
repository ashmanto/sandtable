import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { onPhone, onTablet } from '../test/fixtures'
import { usePhone, useTouch } from './usePhone'

const web = vi.hoisted(() => ({ on: false }))
vi.mock('@/lib/webTransport', async (load) => ({
  ...(await load<typeof import('@/lib/webTransport')>()),
  isWeb: () => web.on
}))

beforeEach(() => void (web.on = true))
afterEach(() => vi.unstubAllGlobals())

it('follows the phone breakpoint live', () => {
  const listeners = new Set<() => void>()
  let matches = true
  const queries: string[] = []
  vi.stubGlobal('matchMedia', (query: string) => {
    queries.push(query)
    return {
      get matches() {
        return matches
      },
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn)
    }
  })
  const { result, unmount } = renderHook(() => usePhone())
  expect(queries).toContain('(max-width: 559px)')
  expect(result.current).toBe(true)
  act(() => {
    matches = false
    listeners.forEach((fn) => fn())
  })
  expect(result.current).toBe(false)
  unmount()
  expect(listeners.size).toBe(0)
})

it("is never a phone in the Mac's window, even when zoom narrows the viewport", () => {
  web.on = false
  onPhone()
  expect(renderHook(() => usePhone()).result.current).toBe(false)
})

it('follows a touch screen live', () => {
  const listeners = new Set<() => void>()
  let matches = true
  const queries: string[] = []
  vi.stubGlobal('matchMedia', (query: string) => {
    queries.push(query)
    return {
      get matches() {
        return matches
      },
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn)
    }
  })
  const { result, unmount } = renderHook(() => useTouch())
  expect(queries).toContain('(pointer: coarse)')
  expect(result.current).toBe(true)
  act(() => {
    matches = false
    listeners.forEach((fn) => fn())
  })
  expect(result.current).toBe(false)
  unmount()
  expect(listeners.size).toBe(0)
})

it("is never touch in the Mac's window", () => {
  web.on = false
  onTablet()
  expect(renderHook(() => useTouch()).result.current).toBe(false)
})

it('is touch but not a phone on an iPad', () => {
  onTablet()
  expect(renderHook(() => useTouch()).result.current).toBe(true)
  expect(renderHook(() => usePhone()).result.current).toBe(false)
})
