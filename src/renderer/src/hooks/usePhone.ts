import { useSyncExternalStore } from 'react'
import { isWeb } from '@/lib/webTransport'

const PHONE = '(max-width: 559px)'

/** Whether a browser's viewport is narrower than the desk's smallest panel, so the app shows its phone layout; live, and never in the Mac's window. */
export function usePhone(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const query = matchMedia(PHONE)
      query.addEventListener('change', changed)
      return () => query.removeEventListener('change', changed)
    },
    () => isWeb() && matchMedia(PHONE).matches
  )
}
