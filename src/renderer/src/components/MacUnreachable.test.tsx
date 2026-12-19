import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { MacUnreachable } from './MacUnreachable'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it("says it can't reach the Mac", () => {
  render(<MacUnreachable reaches={async () => false} onReached={() => {}} />)
  expect(screen.getByRole('heading', { name: "Can't reach your Mac" })).toBeInTheDocument()
  expect(screen.getByText("Check that it's awake and on Tailscale.")).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
})

it('Try again opens the app once the Mac answers', async () => {
  const onReached = vi.fn()
  render(<MacUnreachable reaches={async () => true} onReached={onReached} />)
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await vi.waitFor(() => expect(onReached).toHaveBeenCalled())
})

it("stays while the Mac doesn't answer", async () => {
  const onReached = vi.fn()
  const reaches = vi.fn(async () => false)
  render(<MacUnreachable reaches={reaches} onReached={onReached} />)
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await vi.waitFor(() => expect(reaches).toHaveBeenCalled())
  expect(onReached).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled())
})

it('checks again every 5 seconds and when you return to it', async () => {
  vi.useFakeTimers()
  const reaches = vi.fn(async () => false)
  render(<MacUnreachable reaches={reaches} onReached={() => {}} />)
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(reaches).toHaveBeenCalledTimes(1)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
  expect(reaches).toHaveBeenCalledTimes(2)
})

it('keeps its 5-second check through re-renders', async () => {
  vi.useFakeTimers()
  const reaches = vi.fn(async () => false)
  const { rerender } = render(<MacUnreachable reaches={reaches} onReached={() => {}} />)
  await act(() => vi.advanceTimersByTimeAsync(2000))
  rerender(<MacUnreachable reaches={reaches} onReached={() => {}} />)
  await act(() => vi.advanceTimersByTimeAsync(2000))
  rerender(<MacUnreachable reaches={reaches} onReached={() => {}} />)
  await act(() => vi.advanceTimersByTimeAsync(1000))
  expect(reaches).toHaveBeenCalledTimes(1)
})
