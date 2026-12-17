import { useSyncExternalStore } from 'react'

const PHONE = '(max-width: 559px)'

/** Whether the viewport is narrower than the desk's smallest panel, so the app shows its phone layout; live. */
export function usePhone(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const query = matchMedia(PHONE)
      query.addEventListener('change', changed)
      return () => query.removeEventListener('change', changed)
    },
    () => matchMedia(PHONE).matches
  )
}
