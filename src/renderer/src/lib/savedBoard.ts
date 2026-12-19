import type { BoardView } from '../../../shared/api'
import { loadSaved, saveSaved } from '@/lib/utils'
import { isWeb } from '@/lib/webTransport'

type Stored = { build: string; view: BoardView }

const BUILD = import.meta.url
const key = (projectId: string): string => `board:${projectId}`

/** The board a phone last loaded for a project in this build, or null in the window or when none is stored. */
export function savedBoard(projectId: string): BoardView | null {
  if (!isWeb()) return null
  return (
    loadSaved<Stored | null>(key(projectId), null, (s) =>
      s?.build === BUILD ? (s as Stored) : null
    )?.view ?? null
  )
}

/** Stores a phone's board so its next load in this build can show it at once. */
export function saveBoard(projectId: string, view: BoardView): void {
  if (!isWeb()) return
  try {
    saveSaved(key(projectId), { build: BUILD, view })
  } catch {
    return
  }
}
