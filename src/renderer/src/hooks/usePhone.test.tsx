import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { usePhone } from './usePhone'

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
