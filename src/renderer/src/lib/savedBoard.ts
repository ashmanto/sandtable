import type { BoardView } from '../../../shared/api'
import { parseJson } from '../../../shared/json'
import { isWeb } from '@/lib/webTransport'

const key = (projectId: string): string => `board:${projectId}`

/** The board a phone last loaded for a project, or null in the window or when none is stored. */
export function savedBoard(projectId: string): BoardView | null {
  if (!isWeb()) return null
  return (parseJson(localStorage.getItem(key(projectId)) ?? '') as BoardView | null) ?? null
}

/** Stores a phone's board so its next load can show it at once. */
export function saveBoard(projectId: string, view: BoardView): void {
  if (!isWeb()) return
  try {
    localStorage.setItem(key(projectId), JSON.stringify(view))
  } catch {
    return
  }
}
