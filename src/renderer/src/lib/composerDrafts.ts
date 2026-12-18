import { useEffect, useState } from 'react'
import type { ComposerDraft, DraftImage } from '../../../shared/types'

const EMPTY: ComposerDraft = { text: '', images: [] }

/** The composer drafts this run has read or changed, by key; the main process keeps them across restarts. */
export const composerDrafts = new Map<string, ComposerDraft>()

type Update<T> = T | ((prev: T) => T)

const changed = new Set<(key: string) => void>()

/** Takes a change another viewer saved to the draft under `key`. */
export function applyDraft(key: string, patch: Partial<ComposerDraft>): void {
  const prev = composerDrafts.get(key)
  if (prev)
    composerDrafts.set(key, {
      text: typeof patch.text === 'string' ? patch.text : prev.text,
      images: Array.isArray(patch.images) ? patch.images : prev.images
    })
  changed.forEach((cb) => cb(key))
}

/** The unsent draft saved under `key`, and setters that change and save it even after the composer goes away. */
export function useComposerDraft(key: string): ComposerDraft & {
  setText(text: Update<string>): void
  setImages(images: Update<DraftImage[]>): void
} {
  const [shown, setShown] = useState(() => ({ key, draft: composerDrafts.get(key) ?? EMPTY }))
  if (shown.key !== key) setShown({ key, draft: composerDrafts.get(key) ?? EMPTY })

  useEffect(() => {
    const load = (): void => {
      const kept = composerDrafts.get(key)
      if (kept)
        return setShown((s) => (s.key === key && s.draft !== kept ? { key, draft: kept } : s))
      window.sandtable.app.draft(key).then(
        (draft) => {
          if (!draft || composerDrafts.has(key)) return
          composerDrafts.set(key, draft)
          setShown((s) => (s.key === key ? { key, draft } : s))
        },
        () => {}
      )
    }
    load()
    const reload = (changedKey: string): void => void (changedKey === key && load())
    changed.add(reload)
    return () => void changed.delete(reload)
  }, [key])

  const update = <K extends keyof ComposerDraft>(
    part: K,
    value: Update<ComposerDraft[K]>
  ): void => {
    const prev = composerDrafts.get(key) ?? EMPTY
    const next = { ...prev, [part]: typeof value === 'function' ? value(prev[part]) : value }
    composerDrafts.set(key, next)
    window.sandtable.app.saveDraft(key, { [part]: next[part] })
    setShown((s) => (s.key === key ? { key, draft: next } : s))
  }
  return {
    ...shown.draft,
    setText: (text) => update('text', text),
    setImages: (images) => update('images', images)
  }
}
