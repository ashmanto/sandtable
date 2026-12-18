import { describe, expect, it } from 'vitest'
import type { ConversationEntry } from '../../../shared/types'
import { noteLine, rowsOf, workSummary } from './replies'

const you = (text: string): ConversationEntry => ({ kind: 'user', text })
const note = (text: string): ConversationEntry => ({ kind: 'assistant', text })
const tool = (name: string, summary = ''): Extract<ConversationEntry, { kind: 'tool' }> => ({
  kind: 'tool',
  name,
  summary,
  input: '',
  output: null,
  error: false
})

describe('rowsOf', () => {
  it('merges notes and tools between two user messages into one reply, the last note its answer', () => {
    const entries = [you('go'), note('a'), tool('Read', 'x'), note('b'), you('next')]
    expect(rowsOf(entries, [], true)).toEqual([
      { at: 0, entry: entries[0] },
      {
        at: 1,
        reply: {
          work: [
            { at: 1, entry: entries[1] },
            { at: 2, entry: entries[2] }
          ],
          answer: { at: 3, entry: entries[3] }
        }
      },
      { at: 4, entry: entries[4] }
    ])
  })

  it.each([true, false])('has no answer when the reply ends in a tool call (ended %s)', (ended) => {
    const entries = [you('go'), note('a'), tool('Bash'), note('b'), tool('Bash')]
    const [, row] = rowsOf(entries, [], ended)
    expect(row).toEqual({
      at: 1,
      reply: { work: entries.slice(1).map((entry, i) => ({ at: i + 1, entry })), answer: null }
    })
  })

  it('keeps the newest note as work until the reply ends', () => {
    const entries = [you('go'), tool('Bash'), note('done')]
    expect(rowsOf(entries, [], false)[1]).toMatchObject({
      reply: { work: [{ at: 1 }, { at: 2 }], answer: null }
    })
    expect(rowsOf([...entries, you('more')], [], false)[1]).toMatchObject({
      reply: { work: [{ at: 1 }], answer: { at: 2 } }
    })
  })

  it('splits a reply where a review round shows', () => {
    const entries = [you('go'), tool('Bash'), note('a'), tool('Bash'), note('b')]
    expect(rowsOf(entries, [3], true)).toMatchObject([
      { at: 0 },
      { at: 1, reply: { work: [{ at: 1 }], answer: { at: 2 } } },
      { at: 3, reply: { work: [{ at: 3 }], answer: { at: 4 } } }
    ])
  })

  it('ignores a split at the first entry of a reply', () => {
    const entries = [you('go'), tool('Bash'), note('a')]
    expect(rowsOf(entries, [1], true)).toEqual([
      { at: 0, entry: entries[0] },
      {
        at: 1,
        reply: { work: [{ at: 1, entry: entries[1] }], answer: { at: 2, entry: entries[2] } }
      }
    ])
  })

  it.each([true, false])('has no rows for no entries (ended %s)', (ended) => {
    expect(rowsOf([], [], ended)).toEqual([])
  })

  it('keeps consecutive non-reply entries in rows of their own', () => {
    const entries: ConversationEntry[] = [
      you('a'),
      { kind: 'compact', at: '2026-12-18T00:00:00Z', trigger: 'auto' },
      { kind: 'command', name: '/cost', args: '', output: null },
      you('b')
    ]
    expect(rowsOf(entries, [], false)).toEqual(entries.map((entry, at) => ({ at, entry })))
  })

  it('gives user, stopped, compact, and command entries their own rows', () => {
    const entries: ConversationEntry[] = [
      note('a'),
      { kind: 'user', text: 'Stop', stopped: true },
      note('b'),
      { kind: 'compact', at: '2026-12-18T00:00:00Z', trigger: 'manual' },
      note('c'),
      { kind: 'command', name: '/cost', args: '', output: null },
      note('d')
    ]
    expect(rowsOf(entries, [], true)).toEqual(
      entries.map((entry, at) =>
        entry.kind === 'assistant'
          ? { at, reply: { work: [], answer: { at, entry } } }
          : { at, entry }
      )
    )
  })

  it('puts every note but the last in the work of a reply without tools', () => {
    const entries = [you('go'), note('a'), note('b'), note('c')]
    expect(rowsOf(entries, [], true)[1]).toMatchObject({
      reply: { work: [{ at: 1 }, { at: 2 }], answer: { at: 3 } }
    })
  })
})

describe('workSummary', () => {
  it('counts distinct files and calls by kind, in order', () => {
    expect(
      workSummary([
        tool('Bash'),
        tool('Read', 'a.ts'),
        tool('Read', 'a.ts'),
        tool('Grep', 'x'),
        tool('Read', 'b.ts'),
        tool('Edit', 'c.ts'),
        tool('Write', 'd.ts'),
        ...[1, 2, 3, 4].map(() => tool('Bash'))
      ])
    ).toBe('Read 2 files, edited 2 files, ran 5 commands, searched once')
  })

  it.each([
    { name: 'searches', tools: [tool('Glob'), tool('Grep')], summary: 'Searched 2 times' },
    { name: 'one command', tools: [tool('Bash')], summary: 'Ran 1 command' },
    { name: 'other tools', tools: [tool('Task'), tool('WebFetch')], summary: 'Used 2 other tools' },
    { name: 'one read', tools: [tool('Read', 'a.ts')], summary: 'Read 1 file' },
    {
      name: 'MultiEdit and NotebookEdit as edits',
      tools: [tool('MultiEdit', 'a.ts'), tool('NotebookEdit', 'b.ipynb')],
      summary: 'Edited 2 files'
    }
  ])('summarizes $name', ({ tools, summary }) => {
    expect(workSummary(tools)).toBe(summary)
  })
})

describe('noteLine', () => {
  it.each([
    ['## Plan\n\nDo X', 'Plan'],
    ['**Found** the `bug`\nin a.ts\n\nMore', 'Found the bug in a.ts'],
    ['- first\n- second', 'first second'],
    ['> quoted', 'quoted'],
    ['1. one\n2. _two_ in rows_of', 'one two in rows_of'],
    ['\n  \nAfter a blank line\n\nMore', 'After a blank line'],
    ['See [the docs](https://example.com/a_b) first', 'See the docs first'],
    ['So 2 * 3 is *six*', 'So 2 * 3 is six']
  ])('takes the first paragraph of %j as plain text', (text, line) => {
    expect(noteLine(text)).toBe(line)
  })
})
