import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { fakeSandtable } from '../test/fixtures'
import { applyDraft, composerDrafts, useComposerDraft } from './composerDrafts'

beforeEach(() => {
  window.sandtable = fakeSandtable()
})

it('shows a change another viewer saved to the draft on screen', async () => {
  vi.mocked(window.sandtable.app.draft).mockResolvedValue({ text: 'also fix X', images: [] })
  const { result } = renderHook(() => useComposerDraft('k'))
  await waitFor(() => expect(result.current.text).toBe('also fix X'))
  act(() => applyDraft('k', { text: '' }))
  expect(result.current.text).toBe('')
  expect(composerDrafts.get('k')).toEqual({ text: '', images: [] })
  expect(window.sandtable.app.saveDraft).not.toHaveBeenCalled()
})

it('loads a draft another viewer started while this composer showed none', async () => {
  const { result } = renderHook(() => useComposerDraft('k'))
  await waitFor(() => expect(window.sandtable.app.draft).toHaveBeenCalledTimes(1))
  vi.mocked(window.sandtable.app.draft).mockResolvedValue({ text: 'from the phone', images: [] })
  act(() => applyDraft('k', { text: 'from the phone' }))
  await waitFor(() => expect(result.current.text).toBe('from the phone'))
})

it('updates the kept draft of a composer that is not open', () => {
  composerDrafts.set('k', { text: 'old', images: [] })
  applyDraft('k', { images: [{ id: 'i', name: 'a.png', size: 1, url: 'data:' }] })
  expect(composerDrafts.get('k')).toEqual({
    text: 'old',
    images: [{ id: 'i', name: 'a.png', size: 1, url: 'data:' }]
  })
})
