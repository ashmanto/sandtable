import type { ConversationEntry } from '../../../shared/types'
import { plural } from '@/lib/utils'

type Tool = Extract<ConversationEntry, { kind: 'tool' }>
type Note = Extract<ConversationEntry, { kind: 'assistant' }>
/** A note or tool call in a reply's work. */
export type WorkEntry = Tool | Note
/** One Claude reply: its work (notes and tool calls, in order) and its answer, if it ended on one. */
export type Reply = {
  work: { at: number; entry: WorkEntry }[]
  answer: { at: number; entry: Note } | null
}
/** A conversation row: a reply, or any other entry. */
export type Row =
  { at: number; reply: Reply } | { at: number; entry: Exclude<ConversationEntry, Tool | Note> }

/** Groups entries into replies, cut at user, compact, and command entries and at review-round splits. */
export function rowsOf(entries: ConversationEntry[], splits: number[], ended: boolean): Row[] {
  const rows: Row[] = []
  entries.forEach((entry, at) => {
    const prev = rows[rows.length - 1]
    if (entry.kind !== 'tool' && entry.kind !== 'assistant') rows.push({ at, entry })
    else if (prev && 'reply' in prev && !splits.includes(at)) prev.reply.work.push({ at, entry })
    else rows.push({ at, reply: { work: [{ at, entry }], answer: null } })
  })
  rows.forEach((row, i) => {
    if (!('reply' in row) || (i === rows.length - 1 && !ended)) return
    const last = row.reply.work[row.reply.work.length - 1]
    if (last.entry.kind === 'assistant') {
      row.reply.work.pop()
      row.reply.answer = { at: last.at, entry: last.entry }
    }
  })
  return rows
}

const distinct = (tools: Tool[]): number => new Set(tools.map((t) => t.summary)).size

/** One line summing up a reply's tool calls, such as "Read 2 files, ran 5 commands". */
export function workSummary(tools: Tool[]): string {
  const of = (...names: string[]): Tool[] => tools.filter((t) => names.includes(t.name))
  const edited = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']
  const known = ['Read', ...edited, 'Bash', 'Grep', 'Glob']
  const reads = distinct(of('Read'))
  const edits = distinct(of(...edited))
  const runs = of('Bash').length
  const searches = of('Grep', 'Glob').length
  const others = tools.filter((t) => !known.includes(t.name)).length
  const line = [
    reads && `read ${plural(reads, 'file')}`,
    edits && `edited ${plural(edits, 'file')}`,
    runs && `ran ${plural(runs, 'command')}`,
    searches && (searches === 1 ? 'searched once' : `searched ${searches} times`),
    others && `used ${plural(others, 'other tool')}`
  ]
    .filter(Boolean)
    .join(', ')
  return line.charAt(0).toUpperCase() + line.slice(1)
}

/** A note's first paragraph as plain text on one line. */
export function noteLine(text: string): string {
  return text
    .trim()
    .split(/\n\s*\n/)[0]
    .split('\n')
    .map((line) => line.replace(/^\s*(?:(?:#+|[-*+]|\d+\.)\s+|>\s*)*/, ''))
    .join(' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`|(?<!\s)\*|\*(?!\s)|(?<![A-Za-z0-9])_+|_+(?![A-Za-z0-9])/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
