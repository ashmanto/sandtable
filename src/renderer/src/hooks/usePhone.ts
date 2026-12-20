import { useSyncExternalStore } from 'react'
import { isWeb } from '@/lib/webTransport'

const useWebQuery = (media: string): boolean =>
  useSyncExternalStore(
    (changed) => {
      const query = matchMedia(media)
      query.addEventListener('change', changed)
      return () => query.removeEventListener('change', changed)
    },
    () => isWeb() && matchMedia(media).matches
  )

/** Whether a browser's viewport is narrower than the desk's smallest panel, so the app shows its phone layout; live, and never in the Mac's window. */
export const usePhone = (): boolean => useWebQuery('(max-width: 559px)')

/** Whether a browser's main pointer is a finger, on a phone or an iPad; live, and never in the Mac's window. */
export const useTouch = (): boolean => useWebQuery('(pointer: coarse)')
