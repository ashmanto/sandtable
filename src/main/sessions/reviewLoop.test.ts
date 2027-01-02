import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type {
  Finding,
  FindingsState,
  NewFinding,
  Project,
  PullRequestState,
  RepoChanges,
  SessionRecord,
  Ticket
} from '../../shared/types'
import {
  project,
  session,
  settle,
  setup,
  tempDir,
  tempWorktree,
  ticket,
  timedOut,
  writeTranscript
} from '../test/orchestrator'
import { diffText, reviewArgs, reviewPrompt } from './review'
import { sessionDraft } from '../../shared/drafts'
import { GATE_EVENT, GATE_PUSH_EVENT, GATE_SCRIPT } from './claudeLaunch'
import { GATE_UNCHECKED, LIMIT_CONTINUE, PR_ASK, PUSH_ASK } from './reviewLoop'

vi.mock('../env/tools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../env/tools')>()),
  stopChildren: vi.fn()
}))

beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }))
afterEach(() => {
  vi.useRealTimers()
})

describe('findings', () => {
  const tmux = 'st-p1-octo-shop-147'
  const ready = async (
    over: Partial<SessionRecord> = {},
    findings?: Finding[]
  ): Promise<ReturnType<typeof setup>> => {
    const t = setup({ sessions: [session({ state: 'needsYou', ...over })], findings })
    t.live.add(tmux)
    await t.orch.reconnect()
    await settle()
    return t
  }
  const mine = (over: Partial<Finding> = {}): Finding => ({
    id: 'f1',
    sessionId: 's1',
    source: 'you',
    text: 'Off by one.',
    checked: true,
    ...over
  })

  it('adds a checked finding of yours that survives a restart', async () => {
    const t = await ready()
    const changes: string[] = []
    t.orch.onChange((id) => changes.push(id))
    const added = await t.orch.addFinding('s1', {
      source: 'you',
      text: 'Off by one.',
      worktree: '/repos/shop-wt.noindex/147-dark-mode-toggle',
      path: 'src/a.ts',
      start: 3,
      end: 4,
      anchor: 'let i = 0'
    })
    expect(added).toEqual({
      id: expect.any(String),
      sessionId: 's1',
      source: 'you',
      text: 'Off by one.',
      worktree: '/repos/shop-wt.noindex/147-dark-mode-toggle',
      path: 'src/a.ts',
      start: 3,
      end: 4,
      anchor: 'let i = 0',
      checked: true
    })
    expect(changes).toEqual(['p1'])
    await t.orch.flush()
    const again = await ready({}, t.saved().findings)
    expect(await again.orch.findings('s1')).toEqual({ findings: [added], reviewing: false })
  })

  const wt = '/repos/shop-wt.noindex/147-dark-mode-toggle'

  it('accepts only a finding of yours with a positive line range', async () => {
    const t = await ready()
    for (const bad of [
      { source: 'review' },
      { source: 'check' },
      { start: 0 },
      { start: 1.5 },
      { start: 3, end: 2 },
      { start: 1, end: 2.5 },
      { end: 2 }
    ])
      await expect(
        t.orch.addFinding('s1', {
          source: 'you',
          text: 'x',
          worktree: wt,
          path: 'a.ts',
          ...bad
        } as NewFinding),
        JSON.stringify(bad)
      ).rejects.toThrow('Not a valid finding')
  })

  it('removes an unknown finding without complaint', async () => {
    const t = await ready()
    await expect(t.orch.removeFinding('s1', 'gone')).resolves.toBeUndefined()
  })

  it('refuses an empty finding', async () => {
    const t = await ready()
    await expect(t.orch.addFinding('s1', { source: 'you', text: '  ' })).rejects.toThrow(
      'Enter a finding'
    )
    await expect(
      t.orch.addFinding('s1', { source: 'you', text: 'x', worktree: '/etc', path: 'passwd' })
    ).rejects.toThrow('Not a worktree of this session')
    for (const path of ['/etc/passwd', '../other/a.ts', 'src/../../a.ts'])
      await expect(
        t.orch.addFinding('s1', { source: 'you', text: 'x', worktree: wt, path })
      ).rejects.toThrow('Not a file in this worktree')
    await expect(
      t.orch.addFinding('s1', { source: 'you', text: 'x', path: 'a.ts' })
    ).rejects.toThrow('Not a file in this worktree')
  })

  it('stores only the fields of a new finding, with a one-line range when end is missing', async () => {
    const t = await ready()
    const added = await t.orch.addFinding('s1', {
      source: 'you',
      text: 'x',
      worktree: wt,
      path: 'src/a.ts',
      start: 7,
      anchor: 'a',
      sentAt: '2026-10-01T00:00:00.000Z',
      proposed: true,
      id: 'mine'
    } as NewFinding)
    expect(added).toEqual({
      id: expect.not.stringMatching(/^mine$/),
      sessionId: 's1',
      source: 'you',
      text: 'x',
      worktree: wt,
      path: 'src/a.ts',
      start: 7,
      end: 7,
      anchor: 'a',
      checked: true
    })
  })

  it('checks, keeps, and removes a finding', async () => {
    const t = await ready({}, [mine({ id: 'p', proposed: true, source: 'review' })])
    await t.orch.updateFinding('s1', 'p', { checked: false })
    expect((await t.orch.findings('s1')).findings[0]).toMatchObject({
      checked: false,
      proposed: true
    })
    await t.orch.updateFinding('s1', 'p', { kept: true })
    expect((await t.orch.findings('s1')).findings[0]).not.toHaveProperty('proposed')
    await t.orch.removeFinding('s1', 'p')
    expect((await t.orch.findings('s1')).findings).toEqual([])
    await t.orch.flush()
    expect(t.saved().findings).toEqual([])
    await expect(t.orch.updateFinding('s1', 'p', { checked: true })).rejects.toThrow(
      'Unknown finding'
    )
  })

  it("lists only the session's own findings", async () => {
    const t = await ready({}, [mine(), mine({ id: 'f2', sessionId: 's2' })])
    expect((await t.orch.findings('s1')).findings.map((f) => f.id)).toEqual(['f1'])
  })

  it('drops the findings of a session no longer in the store', async () => {
    const t = await ready({}, [mine(), mine({ id: 'gone', sessionId: 'nope' })])
    await t.orch.removeFinding('s1', 'f1')
    await t.orch.flush()
    expect(t.saved().findings).toEqual([])
    await expect(t.orch.findings('nope')).rejects.toThrow('Unknown session')
  })

  it('drops the findings of a session whose project is gone at load', async () => {
    const t = setup({
      sessions: [session({ state: 'needsYou' }), session({ id: 's9', projectId: 'gone' })],
      findings: [mine(), mine({ id: 'orphan', sessionId: 's9' })]
    })
    await t.orch.reconnect()
    await t.orch.flush()
    expect(t.saved().findings.map((f) => f.id)).toEqual(['f1'])
  })

  it('anchors a CRLF file, and skips a link or a file over 5 MB', async () => {
    const wt = tempDir('st-wt-')
    writeFileSync(join(wt, 'crlf.ts'), 'a\r\nb\r\nlet i = 0\r\n')
    writeFileSync(join(wt, 'real.ts'), 'a\nlet i = 0\n')
    symlinkSync(join(wt, 'real.ts'), join(wt, 'link.ts'))
    writeFileSync(join(wt, 'big.ts'), 'let i = 0\n' + 'x'.repeat(5_000_001))
    const at = (id: string, path: string): Finding =>
      mine({ id, worktree: wt, path, start: 9, end: 9, anchor: 'let i = 0' })
    const t = await ready({ worktrees: [wt] }, [
      at('c', 'crlf.ts'),
      at('l', 'link.ts'),
      at('b', 'big.ts')
    ])
    await t.orch.sendFindings('s1', ['c', 'l', 'b'])
    const text = t.deps.tmux.pasteTmux.mock.calls[0][1]
    expect(text).toContain('1. crlf.ts:3\n')
    expect(text).toContain('2. link.ts:9\n')
    expect(text).toContain('3. big.ts:9\n')
  })

  it("drops a removed project's findings", async () => {
    const t = await ready({}, [mine()])
    await t.orch.removeProject('p1')
    expect(t.saved().findings).toEqual([])
  })

  it('refuses to send while the session is finished', async () => {
    const t = await ready({ state: 'finished' }, [mine()])
    await expect(t.orch.sendFindings('s1', ['f1'])).rejects.toThrow(
      "The session isn't running. Resume it to send."
    )
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
  })

  it('sends while Claude is working, for Claude Code to queue', async () => {
    const t = await ready({ state: 'running' }, [mine()])
    await t.orch.sendFindings('s1', ['f1'])
    expect(t.deps.tmux.pasteTmux).toHaveBeenCalledTimes(1)
    expect(t.deps.tmux.enterTmux).toHaveBeenCalledTimes(1)
  })

  const asking = 'Claude is asking you something. Answer it in the terminal first.'

  it('refuses to send while Claude asks you something, until the turn moves on', async () => {
    const t = await ready({}, [mine()])
    t.emit('s1', 'needsYou', true)
    expect(t.orch.session('s1')?.asking).toBe(true)
    await expect(t.orch.sendFindings('s1', ['f1'])).rejects.toThrow(asking)
    t.emit('s1', 'idle', true)
    await expect(t.orch.sendFindings('s1', ['f1'])).rejects.toThrow(asking)
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
    t.emit('s1', 'needsYou', false)
    await t.orch.sendFindings('s1', ['f1'])
    expect(t.deps.tmux.pasteTmux).toHaveBeenCalledTimes(1)
    await t.orch.flush()
    expect(t.saved().sessions[0]).not.toHaveProperty('asking')
  })

  it('saves and announces asking even when the state stays', async () => {
    const t = await ready({}, [mine()])
    const changes: string[] = []
    t.orch.onChange((id) => changes.push(id))
    t.emit('s1', null, true)
    expect(changes).toEqual(['p1'])
    await t.orch.flush()
    expect(t.saved().sessions[0].asking).toBe(true)
  })

  it('refuses to send while the session is resuming', async () => {
    const t = await ready({ worktrees: [tempWorktree()], remoteControl: true }, [mine()])
    let release = (): void => undefined
    t.deps.tmux.startTmux.mockImplementationOnce(
      (name) => new Promise((r) => (release = () => r(void t.live.add(name))))
    )
    const restarted = t.orch.setRemoteControl('s1', false)
    await vi.waitFor(() => expect(t.deps.tmux.startTmux).toHaveBeenCalled())
    t.orch.session('s1')!.state = 'needsYou'
    await expect(t.orch.sendFindings('s1', ['f1'])).rejects.toThrow(
      'The session is still starting.'
    )
    release()
    await restarted
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
  })

  it('checks the state again after reading the files, right before pasting', async () => {
    const wt = tempDir('st-wt-')
    writeFileSync(join(wt, 'a.ts'), 'x\n')
    const t = await ready({ worktrees: [wt] }, [
      mine({ worktree: wt, path: 'a.ts', start: 1, end: 1, anchor: 'x' })
    ])
    const sending = t.orch.sendFindings('s1', ['f1'])
    t.emit('s1', 'needsYou', true)
    await expect(sending).rejects.toThrow('Claude is asking you something')
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
  })

  it('marks the findings sent when the paste landed but Enter did not', async () => {
    const t = await ready({}, [mine()])
    t.deps.tmux.enterTmux.mockRejectedValueOnce(new Error('tmux send-keys failed'))
    await expect(t.orch.sendFindings('s1', ['f1'])).rejects.toThrow(
      "Pasted, but Enter didn't reach the session. Press Enter in the terminal."
    )
    expect((await t.orch.findings('s1')).findings[0].sentAt).toBe('2026-10-24T12:00:00.000Z')
    await t.orch.flush()
    expect(t.saved().findings[0].sentAt).toBe('2026-10-24T12:00:00.000Z')
  })

  it('strips control characters from the whole message, so nothing ends the bracketed paste', async () => {
    const t = await ready({}, [
      mine({ worktree: '/w', path: 'src/\x1b[201~evil.ts', start: 1, end: 1 })
    ])
    await t.orch.sendFindings('s1', ['f1'])
    const text = t.deps.tmux.pasteTmux.mock.calls[0][1]
    expect(text).not.toContain('\x1b')
    expect(text).toContain('1. src/[201~evil.ts:1\n')
  })

  it('pastes the unsent findings anchored to the worktree file, then marks them sent', async () => {
    const wt = tempDir('st-wt-')
    mkdirSync(join(wt, 'src'))
    writeFileSync(join(wt, 'src/a.ts'), 'import x\n\nlet i = 0\ni++\n')
    const t = await ready({ state: 'idle', worktrees: [wt] }, [
      mine({ worktree: wt, path: 'src/a.ts', start: 1, end: 2, anchor: 'let i = 0' }),
      mine({ id: 'old', worktree: wt, path: 'src/a.ts', start: 9, end: 9, anchor: 'gone' }),
      mine({ id: 'p', proposed: true, text: 'Proposed.' }),
      mine({ id: 'sent', sentAt: '2026-10-23T00:00:00.000Z', text: 'Sent.' })
    ])
    const changes: string[] = []
    t.orch.onChange((id) => changes.push(id))
    t.deps.tmux.pasteTmux.mockImplementationOnce(async () => {
      expect(
        (await t.orch.findings('s1')).findings.every((f) => f.id === 'sent' || !f.sentAt)
      ).toBe(true)
    })
    await t.orch.sendFindings('s1', ['f1', 'old', 'p', 'sent'])
    expect(t.deps.tmux.pasteTmux).toHaveBeenCalledWith(
      tmux,
      [
        'Review findings to address:',
        '',
        '1. src/a.ts:3-4',
        '   Off by one.',
        '2. src/a.ts:9',
        '   Off by one.'
      ].join('\n')
    )
    const sent = (await t.orch.findings('s1')).findings
    expect(sent.map((f) => [f.id, f.sentAt])).toEqual([
      ['f1', '2026-10-24T12:00:00.000Z'],
      ['old', '2026-10-24T12:00:00.000Z'],
      ['p', undefined],
      ['sent', '2026-10-23T00:00:00.000Z']
    ])
    expect(changes).toEqual(['p1'])
    await t.orch.flush()
    expect(t.saved().findings[0].sentAt).toBe('2026-10-24T12:00:00.000Z')
  })

  it('leaves the findings unsent when the paste fails', async () => {
    const t = await ready({}, [mine()])
    t.deps.tmux.pasteTmux.mockRejectedValueOnce(new Error('tmux paste-buffer failed'))
    await expect(t.orch.sendFindings('s1', ['f1'])).rejects.toThrow('tmux paste-buffer failed')
    expect((await t.orch.findings('s1')).findings[0].sentAt).toBeUndefined()
  })

  it('refuses a second send while the first is pasting', async () => {
    const t = await ready({}, [mine(), mine({ id: 'f2' })])
    let release = (): void => undefined
    t.deps.tmux.pasteTmux.mockImplementationOnce(() => new Promise((r) => (release = () => r())))
    const first = t.orch.sendFindings('s1', ['f1'])
    await settle()
    await expect(t.orch.sendFindings('s1', ['f2'])).rejects.toThrow('Already sending')
    release()
    await first
    expect(t.deps.tmux.pasteTmux).toHaveBeenCalledTimes(1)
  })

  it('pastes nothing when no chosen finding is left to send', async () => {
    const t = await ready({}, [mine({ proposed: true })])
    await t.orch.sendFindings('s1', ['f1'])
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
  })
})

describe('review', () => {
  const diff = (): Omit<RepoChanges, 'worktree'> => ({
    base: 'origin/main',
    files: [
      {
        path: 'src/a.ts',
        change: 'modified',
        added: 1,
        removed: 0,
        hunks: [{ header: '@@ -0,0 +1 @@', lines: [{ kind: 'added', text: 'let i = 1', new: 1 }] }]
      }
    ]
  })
  const reply = (reason: string): { stdout: string; stderr: string; code: number } => ({
    stdout: JSON.stringify({
      is_error: false,
      structured_output: {
        findings: [{ path: 'src/a.ts', start: 1, end: 1, severity: 'high', reason }]
      }
    }),
    stderr: '',
    code: 0
  })
  const ready = async (
    findings: Finding[] = []
  ): Promise<ReturnType<typeof setup> & { wt: string }> => {
    const wt = tempDir('st-wt-')
    const t = setup({ sessions: [session({ state: 'needsYou', worktrees: [wt] })], findings })
    t.deps.git.changes.mockResolvedValue(diff())
    await t.orch.reconnect()
    return { ...t, wt }
  }
  const old = (over: Partial<Finding>): Finding => ({
    id: 'x',
    sessionId: 's1',
    source: 'review',
    text: 'Old.',
    checked: true,
    ...over
  })

  it('runs a read-only review in the first worktree, records it, and stores proposals', async () => {
    const t = await ready()
    t.deps.claude.print.mockResolvedValueOnce(reply('Starts at 1.'))
    await t.orch.review('s1')
    const [cwd, args, env, timeout] = t.deps.claude.print.mock.calls[0]
    const runId = args[args.indexOf('--session-id') + 1]
    expect([cwd, env, timeout]).toEqual([t.wt, undefined, 600_000])
    expect(args).toEqual(
      reviewArgs(reviewPrompt(diffText([{ worktree: t.wt, ...diff() }])), runId, '#147')
    )
    expect(t.saved().runs).toEqual([
      { projectId: 'p1', ticketKey: 'octo/shop#147', claudeDir: t.claudeDir, id: runId }
    ])
    expect(await t.orch.findings('s1')).toEqual({
      reviewing: false,
      reviews: { count: 1, at: '2026-10-24T12:00:00.000Z' },
      findings: [
        {
          id: expect.any(String),
          sessionId: 's1',
          source: 'review',
          text: 'Starts at 1.',
          worktree: t.wt,
          path: 'src/a.ts',
          start: 1,
          end: 1,
          anchor: 'let i = 1',
          severity: 'high',
          review: 1,
          proposed: true,
          checked: true
        }
      ]
    })
    await t.orch.flush()
    expect(t.saved().findings).toHaveLength(1)
    expect(t.saved().sessions[0].reviews).toEqual({ count: 1, at: '2026-10-24T12:00:00.000Z' })
  })

  const promptOf = (t: ReturnType<typeof setup>, call = 0): string =>
    t.deps.claude.print.mock.calls[call][1].at(-1)!
  const withCriteria = ticket({ body: 'Add a toggle.\n\n## Done when\n\n- A works\n- B works' })
  const synced = async (
    note?: string,
    over = withCriteria
  ): Promise<ReturnType<typeof setup> & { wt: string }> => {
    const wt = tempDir('st-wt-')
    const t = setup({
      sessions: [session({ state: 'needsYou', worktrees: [wt], ...(note && { note }) })],
      tickets: [over]
    })
    t.deps.git.changes.mockResolvedValue(diff())
    await t.orch.reconnect()
    await t.orch.sync('p1')
    return { ...t, wt }
  }

  it('reviews against the ticket and its note', async () => {
    const t = await synced('Also rename X.')
    t.deps.claude.print.mockResolvedValueOnce(reply('r'))
    await t.orch.review('s1')
    expect(promptOf(t)).toContain('<issue>\nYour note for this session:\nAlso rename X.')
    expect(promptOf(t)).toContain('- B works\n</issue>')
  })

  it('gives the review the whole body of a long ticket', async () => {
    const body = `${'x'.repeat(20_000)}\n\n## Done when\n\n- Z works`
    const t = await synced(undefined, ticket({ body }))
    t.deps.claude.print.mockResolvedValueOnce(reply('r'))
    await t.orch.review('s1')
    expect(promptOf(t)).toContain('- Z works\n</issue>')
    expect(promptOf(t)).not.toContain('[Body truncated')
  })

  it('falls back to the diff-only prompt when the ticket left the sync', async () => {
    const t = await ready()
    t.deps.board.tickets.mockResolvedValue([])
    await t.orch.sync('p1')
    t.deps.claude.print.mockResolvedValueOnce(reply('r'))
    await t.orch.review('s1')
    expect(promptOf(t)).toBe(reviewPrompt(diffText([{ worktree: t.wt, ...diff() }])))
  })

  it('numbers each review and its proposals, and leaves the count when a review fails', async () => {
    const t = await ready()
    t.deps.claude.print.mockResolvedValueOnce(reply('One.'))
    await t.orch.review('s1')
    t.deps.claude.print.mockRejectedValueOnce(new Error('boom'))
    await expect(t.orch.review('s1')).rejects.toThrow()
    t.deps.claude.print.mockResolvedValueOnce({
      stdout: JSON.stringify({ is_error: false, structured_output: {} }),
      stderr: '',
      code: 0
    })
    await expect(t.orch.review('s1')).rejects.toThrow("Claude didn't return an answer")
    expect((await t.orch.findings('s1')).reviews?.count).toBe(1)
    t.deps.claude.print.mockResolvedValueOnce(reply('Two.'))
    await t.orch.review('s1')
    const state = await t.orch.findings('s1')
    expect(state.reviews?.count).toBe(2)
    expect(state.findings.map((f) => [f.text, f.review])).toEqual([['Two.', 2]])
  })

  it('resolves with how many proposals it stored', async () => {
    const t = await ready()
    t.deps.claude.print.mockResolvedValueOnce(reply('r'))
    expect(await t.orch.review('s1')).toBe(1)
    t.deps.claude.print.mockResolvedValueOnce({
      stdout: JSON.stringify({ is_error: false, structured_output: { findings: [] } }),
      stderr: '',
      code: 0
    })
    expect(await t.orch.review('s1')).toBe(0)
  })

  it('stores nothing when the project or worktree goes while the review runs', async () => {
    const t = await ready()
    t.deps.claude.print.mockImplementationOnce(async () => {
      t.orch.session('s1')!.removedAt = '2026-10-24T12:00:00.000Z'
      return reply('r')
    })
    await expect(t.orch.review('s1')).rejects.toThrow('The worktree was removed')
    expect((await t.orch.findings('s1')).findings).toEqual([])
    delete t.orch.session('s1')!.removedAt
    t.deps.claude.print.mockImplementationOnce(async () => {
      await t.orch.removeProject('p1')
      return reply('r')
    })
    await expect(t.orch.review('s1')).rejects.toThrow('Unknown project')
    await t.orch.flush()
    expect(t.saved().findings).toEqual([])
  })

  it('replaces the proposals you have not decided on and keeps the rest', async () => {
    const t = await ready([
      old({ id: 'undecided', proposed: true }),
      old({ id: 'kept' }),
      old({ id: 'other', sessionId: 's2', proposed: true })
    ])
    t.deps.claude.print.mockResolvedValueOnce(reply('New.'))
    await t.orch.review('s1')
    expect((await t.orch.findings('s1')).findings.map((f) => f.id === 'kept' || f.text)).toEqual([
      true,
      'New.'
    ])
  })

  it('shows the review while it runs and refuses a second one', async () => {
    const t = await ready()
    let release = (): void => undefined
    t.deps.claude.print.mockImplementationOnce(
      () => new Promise((r) => (release = () => r(reply('r'))))
    )
    const first = t.orch.review('s1')
    await settle()
    expect((await t.orch.findings('s1')).reviewing).toBe(true)
    await expect(t.orch.review('s1')).rejects.toThrow('A review is already running')
    release()
    await first
    expect((await t.orch.findings('s1')).reviewing).toBe(false)
  })

  it('keeps the last failure until the next review and leaves the proposals', async () => {
    const t = await ready([old({ id: 'undecided', proposed: true })])
    t.deps.claude.print.mockImplementationOnce(timedOut(600_000))
    await expect(t.orch.review('s1')).rejects.toThrow("Review didn't finish within 10 minutes")
    expect(await t.orch.findings('s1')).toMatchObject({
      reviewing: false,
      reviewError: "Review didn't finish within 10 minutes",
      findings: [{ id: 'undecided' }]
    })
    t.deps.claude.print.mockResolvedValueOnce(reply('r'))
    await t.orch.review('s1')
    expect(await t.orch.findings('s1')).not.toHaveProperty('reviewError')
  })

  it('lets a review of several worktrees read the others', async () => {
    const [first, other] = [tempDir('st-wt-'), tempDir('st-wt-')]
    const t = setup({ sessions: [session({ state: 'needsYou', worktrees: [first, other] })] })
    t.deps.git.changes.mockResolvedValue(diff())
    t.deps.claude.print.mockResolvedValueOnce(reply('r'))
    await t.orch.reconnect()
    await t.orch.review('s1')
    const [cwd, args] = t.deps.claude.print.mock.calls[0]
    expect(cwd).toBe(first)
    expect(args.slice(args.indexOf('--add-dir'), args.indexOf('--add-dir') + 2)).toEqual([
      '--add-dir',
      other
    ])
  })

  it('skips a session with no changes', async () => {
    const t = await ready()
    t.deps.git.changes.mockResolvedValue({ base: 'origin/main', files: [] })
    await expect(t.orch.review('s1')).rejects.toThrow('No changes to review')
    expect(t.deps.claude.print).not.toHaveBeenCalled()
  })
})

describe('automatic review', () => {
  const tmux = 'st-p1-octo-shop-147'
  const diff = (text = 'let i = 1'): Omit<RepoChanges, 'worktree'> => ({
    base: 'origin/main',
    files: [
      {
        path: 'src/a.ts',
        change: 'modified',
        added: 1,
        removed: 0,
        hunks: [{ header: '@@ -0,0 +1 @@', lines: [{ kind: 'added', text, new: 1 }] }]
      }
    ]
  })
  const reply = (
    ...severities: ('high' | 'medium' | 'low')[]
  ): { stdout: string; stderr: string; code: number } => ({
    stdout: JSON.stringify({
      is_error: false,
      structured_output: {
        findings: severities.map((severity, i) => ({
          path: 'src/a.ts',
          start: 1,
          end: 1,
          severity,
          reason: `${severity} ${i}`
        }))
      }
    }),
    stderr: '',
    code: 0
  })
  const pr: PullRequestState = {
    repo: 'octo/shop',
    number: 12,
    title: 'Dark mode',
    url: 'https://github.com/octo/shop/pull/12',
    reviewDecision: null,
    stage: 'checksFailing',
    mergeable: 'MERGEABLE',
    base: 'main',
    head: 'c0ffee',
    tree: 'tree',
    checks: [
      { name: 'test', state: 'failing', jobId: 501 },
      { name: 'lint', state: 'failing' },
      { name: 'build', state: 'passing', jobId: 502 }
    ],
    threads: [
      {
        id: 'T_1',
        path: 'src/a.ts',
        line: 1,
        startLine: null,
        anchor: null,
        author: 'rev',
        body: 'Off by one.',
        url: 'u1'
      }
    ]
  }
  const ready = async (
    over: Partial<Project> = { autoReview: true },
    tickets?: Ticket[],
    own: Partial<SessionRecord> = {},
    prs: PullRequestState[] = [{ ...pr, checks: [], threads: [] }]
  ): Promise<ReturnType<typeof setup>> => {
    const base = tempDir('st-auto-')
    const wt = join(base, 'shop-wt.noindex', '147-dark-mode-toggle')
    mkdirSync(wt, { recursive: true })
    const repos = [{ github: 'octo/shop', path: join(base, 'shop') }]
    const t = setup({
      projects: [{ ...project, repos, ...over }],
      sessions: [session({ worktrees: [wt], ...own })],
      tickets
    })
    t.live.add(tmux)
    t.deps.git.changes.mockResolvedValue(diff())
    t.deps.pullRequests.mockResolvedValue(prs)
    t.deps.claude.print.mockResolvedValue(reply('high', 'medium'))
    await t.orch.reconnect()
    await settle()
    return t
  }
  const auto = async (t: ReturnType<typeof setup>): Promise<FindingsState['auto']> =>
    (await t.orch.findings('s1')).auto
  const endTurn = async (t: ReturnType<typeof setup>, rounds: number): Promise<void> => {
    t.emit('s1', 'running')
    t.emit('s1', 'needsYou')
    await vi.waitFor(async () => expect((await auto(t))?.rounds).toBe(rounds))
    await settle()
  }
  const reviewNotices = (t: ReturnType<typeof setup>): string[] =>
    t.deps.notify.mock.calls.filter(([title]) => title.startsWith('Review: ')).map((c) => c[1])

  const held = (t: ReturnType<typeof setup>): (() => void) => {
    let release = (): void => undefined
    let printed = (): void => undefined
    const started = new Promise<void>((r) => (printed = r))
    t.deps.board.tickets.mockImplementation(async () => {
      await started
      return [ticket()]
    })
    const answer = t.deps.claude.print.getMockImplementation()
    t.deps.claude.print.mockImplementationOnce(async (...args) => {
      printed()
      await new Promise<void>((r) => (release = r))
      return answer!(...args)
    })
    return () => release()
  }
  const titles = (t: ReturnType<typeof setup>): string[] =>
    t.deps.notify.mock.calls.map(([title]) => title)

  it('notifies once when a round starts, with the ticket title, to open Changes', async () => {
    const t = await ready()
    await endTurn(t, 1)
    const notices = t.deps.notify.mock.calls.filter(([title]) => title === 'Reviewing: shop#147')
    expect(notices.map((n) => n[1])).toEqual(['Dark mode toggle'])
    expect(notices[0][2]).toEqual({ projectId: 'p1', ticketKey: 'octo/shop#147', tab: 'changes' })
  })

  it('shows Reviewing while the round runs, keeps it at a Needs you event, and Needs you after', async () => {
    const t = await ready()
    const release = held(t)
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.claude.print).toHaveBeenCalled())
    expect(t.orch.session('s1')?.state).toBe('reviewing')
    t.emit('s1', 'needsYou')
    await settle()
    expect(t.orch.session('s1')?.state).toBe('reviewing')
    expect(t.orch.needsYouCount()).toBe(0)
    release()
    await vi.waitFor(async () => expect((await auto(t))?.rounds).toBe(1))
    await settle()
    expect(t.orch.session('s1')?.state).toBe('needsYou')
  })

  it('lets Running win during the round', async () => {
    const t = await ready()
    const release = held(t)
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.claude.print).toHaveBeenCalled())
    t.emit('s1', 'running')
    expect(t.orch.session('s1')?.state).toBe('running')
    release()
    await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
    expect(t.orch.session('s1')?.state).toBe('running')
  })

  it("doesn't change the state or record a round for a review you start", async () => {
    const t = await ready({}, undefined, { state: 'needsYou' })
    const reviewed = t.orch.review('s1')
    await vi.waitFor(() => expect(t.deps.claude.print).toHaveBeenCalled())
    expect(t.orch.session('s1')?.state).toBe('needsYou')
    await reviewed
    expect(t.orch.session('s1')?.state).toBe('needsYou')
    expect(t.orch.session('s1')).not.toHaveProperty('reviewRounds')
    expect(titles(t).filter((x) => x.startsWith('Reviewing'))).toEqual([])
  })

  it('sends the held Needs you at the end of a round that found nothing', async () => {
    const t = await ready()
    t.deps.claude.print.mockResolvedValue(reply())
    const release = held(t)
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.claude.print).toHaveBeenCalled())
    await settle()
    expect(titles(t)).toEqual(['Reviewing: shop#147'])
    release()
    await vi.waitFor(() =>
      expect(titles(t)).toEqual(['Reviewing: shop#147', 'Needs you: shop#147'])
    )
  })

  it.each([
    ['sent', ['high'] as const, ['Reviewing: shop#147']],
    ['left waiting', ['medium'] as const, ['Reviewing: shop#147', 'Review: shop#147']]
  ])("doesn't send the held Needs you when a proposal was %s", async (_, severities, expected) => {
    const t = await ready()
    t.deps.claude.print.mockResolvedValue(reply(...severities))
    const release = held(t)
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.claude.print).toHaveBeenCalled())
    await settle()
    release()
    await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
    await settle()
    expect(titles(t)).toEqual(expected)
  })

  it('records each round with where it started in the conversation, what it sent, and what waits', async () => {
    const t = await ready()
    const say = (text: string): string =>
      JSON.stringify({ type: 'user', message: { role: 'user', content: text } })
    writeTranscript(join(t.claudeDir, 'projects', 'x', 's1.jsonl'), `${say('a')}\n${say('b')}`)
    await endTurn(t, 1)
    expect(t.orch.session('s1')?.reviewRounds).toEqual([
      {
        at: 2,
        round: 1,
        startedAt: expect.any(String),
        files: 1,
        endedAt: expect.any(String),
        found: 2,
        sent: 1,
        waiting: 1
      }
    ])
  })

  it('counts where a round started before the review writes anything', async () => {
    const t = await ready()
    const say = (text: string): string =>
      JSON.stringify({ type: 'user', message: { role: 'user', content: text } })
    const file = join(t.claudeDir, 'projects', 'x', 's1.jsonl')
    writeTranscript(file, `${say('a')}\n${say('b')}`)
    const answer = t.deps.claude.print.getMockImplementation()!
    t.deps.claude.print.mockImplementationOnce(async (...args) => {
      writeTranscript(file, `${say('a')}\n${say('b')}\n${say('c')}`)
      return answer(...args)
    })
    await endTurn(t, 1)
    expect(t.orch.session('s1')?.reviewRounds?.[0].at).toBe(2)
  })

  it("doesn't show Reviewing at a later turn end of a round that started while Claude worked", async () => {
    const t = await ready()
    const release = held(t)
    const prs = t.deps.pullRequests.getMockImplementation()!
    t.deps.pullRequests.mockImplementationOnce(async (...args) => {
      t.emit('s1', 'running')
      return prs(...args)
    })
    t.emit('s1', 'needsYou')
    await vi.waitFor(async () => expect((await t.orch.findings('s1')).reviewing).toBe(true))
    expect(t.orch.session('s1')?.state).toBe('running')
    t.emit('s1', 'needsYou')
    expect(t.orch.session('s1')?.state).toBe('needsYou')
    release()
    await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
  })

  it("doesn't show Reviewing again when you sent a message during the round and Claude ends that turn", async () => {
    const t = await ready()
    const release = held(t)
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.orch.session('s1')?.state).toBe('reviewing'))
    t.emit('s1', 'running')
    t.emit('s1', 'needsYou')
    expect(t.orch.session('s1')?.state).toBe('needsYou')
    release()
    await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
  })

  it('records a round that starts while Claude works as soon as it starts', async () => {
    const t = await ready()
    const release = held(t)
    const prs = t.deps.pullRequests.getMockImplementation()!
    t.deps.pullRequests.mockImplementationOnce(async (...args) => {
      t.emit('s1', 'running')
      return prs(...args)
    })
    t.emit('s1', 'needsYou')
    await vi.waitFor(async () => expect((await t.orch.findings('s1')).reviewing).toBe(true))
    await settle()
    const saved = t.deps.store.save.mock.calls.at(-1)?.[0]
    expect(saved?.sessions.find((x) => x.id === 's1')?.reviewRounds).toHaveLength(1)
    release()
    await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
  })

  it('waits for the board sync before sending a held Needs you, so a ticket moved to Done gets none', async () => {
    const t = await ready()
    let open = (): void => undefined
    const gate = new Promise<void>((r) => (open = r))
    t.deps.board.tickets.mockImplementation(async () => {
      await gate
      return [ticket({ status: 'Done' })]
    })
    t.deps.pullRequests.mockResolvedValue([])
    t.emit('s1', 'needsYou')
    await settle()
    open()
    await settle()
    expect(titles(t)).toEqual([])
  })

  it('holds the Needs you for a round that ends before the board sync does', async () => {
    const t = await ready()
    let open = (): void => undefined
    const gate = new Promise<void>((r) => (open = r))
    t.deps.board.tickets.mockImplementation(async () => {
      await gate
      return [ticket()]
    })
    t.deps.claude.print.mockResolvedValue(reply('medium'))
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
    open()
    await settle()
    expect(titles(t)).toEqual(['Reviewing: shop#147', 'Review: shop#147'])
  })

  it('leaves out where a round started when the conversation count fails, and still records it', async () => {
    const t = await ready()
    mkdirSync(join(t.claudeDir, 'projects', 'x', 's1.jsonl'), { recursive: true })
    await endTurn(t, 1)
    expect(t.orch.session('s1')?.reviewRounds?.[0]).not.toHaveProperty('at')
    expect(t.orch.session('s1')?.reviewRounds?.[0]).toMatchObject({ round: 1, sent: 1 })
  })

  it('holds the Needs you when the board sync finishes before the round starts', async () => {
    const t = await ready()
    t.deps.claude.print.mockResolvedValue(reply())
    let open = (): void => undefined
    const gate = new Promise<void>((r) => (open = r))
    const prs = t.deps.pullRequests.getMockImplementation()!
    t.deps.pullRequests.mockImplementation(async (...args) => {
      await gate
      return prs(...args)
    })
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.board.tickets).toHaveBeenCalledTimes(2))
    await settle()
    expect(titles(t)).toEqual([])
    open()
    await vi.waitFor(() =>
      expect(titles(t)).toEqual(['Reviewing: shop#147', 'Needs you: shop#147'])
    )
  })

  it('sends the held Needs you once when the round finds no pull request', async () => {
    const t = await ready()
    let open = (): void => undefined
    const gate = new Promise<void>((r) => (open = r))
    t.deps.pullRequests.mockImplementation(async () => {
      await gate
      return []
    })
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.board.tickets).toHaveBeenCalledTimes(2))
    await settle()
    expect(titles(t)).toEqual([])
    open()
    await vi.waitFor(() => expect(titles(t)).toEqual(['Needs you: shop#147']))
    await settle()
    expect(titles(t)).toEqual(['Needs you: shop#147'])
  })

  it('shows Needs you and notifies right away when Claude asks during the round', async () => {
    const t = await ready()
    const release = held(t)
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.claude.print).toHaveBeenCalled())
    t.emit('s1', 'running')
    t.emit('s1', 'needsYou', true)
    expect(t.orch.session('s1')?.state).toBe('needsYou')
    await vi.waitFor(() => expect(titles(t)).toContain('Needs you: shop#147'))
    release()
    await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
  })

  const gated = (t: ReturnType<typeof setup>): (() => void) => {
    let open = (): void => undefined
    const gate = new Promise<void>((r) => (open = r))
    const prs = t.deps.pullRequests.getMockImplementation()!
    t.deps.pullRequests.mockImplementationOnce(async (...args) => {
      await gate
      return prs(...args)
    })
    return () => open()
  }

  it("doesn't show Reviewing for a round that starts while Claude asks, and notifies Needs you", async () => {
    const t = await ready()
    const open = gated(t)
    const release = held(t)
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.pullRequests).toHaveBeenCalled())
    t.emit('s1', 'running')
    t.emit('s1', 'needsYou', true)
    open()
    await vi.waitFor(() => expect(t.deps.claude.print).toHaveBeenCalled())
    expect(t.orch.session('s1')?.state).toBe('needsYou')
    await vi.waitFor(() => expect(titles(t)).toContain('Needs you: shop#147'))
    expect(titles(t).filter((x) => x.startsWith('Reviewing'))).toEqual([])
    release()
    await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
  })

  it("doesn't hold a capped session's Needs you during a pending round", async () => {
    const t = await ready()
    const open = gated(t)
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.pullRequests).toHaveBeenCalled())
    t.emit('s1', 'running')
    t.orch.session('s1')!.capped = true
    t.emit('s1', 'needsYou')
    await vi.waitFor(() =>
      expect(t.deps.notify).toHaveBeenCalledWith('Needs you: shop#147', 'Reached its token cap', {
        projectId: 'p1',
        ticketKey: 'octo/shop#147'
      })
    )
    open()
    await settle()
    expect(t.orch.session('s1')?.state).toBe('needsYou')
    expect(titles(t).filter((x) => x.startsWith('Reviewing'))).toEqual([])
  })

  it('records no round when you start a review before the round does', async () => {
    const t = await ready()
    let open = (): void => undefined
    const gate = new Promise<void>((r) => (open = r))
    t.deps.fingerprint.mockImplementationOnce(async () => {
      await gate
      return 'tree\n'
    })
    let release = (): void => undefined
    t.deps.claude.print.mockImplementationOnce(
      () => new Promise((r) => (release = () => r(reply('medium'))))
    )
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.fingerprint).toHaveBeenCalled())
    const manual = t.orch.review('s1')
    open()
    await vi.waitFor(async () =>
      expect((await t.orch.findings('s1')).autoReviewing).toBeUndefined()
    )
    release()
    await manual
    await settle()
    expect(t.orch.session('s1')).not.toHaveProperty('reviewRounds')
    expect(t.orch.session('s1')?.state).toBe('needsYou')
  })

  it('runs the round and refuses your review when you click Review as the round starts', async () => {
    const t = await ready()
    let manual: Promise<unknown> | undefined
    t.deps.notify.mockImplementation((title) => {
      if (title.startsWith('Reviewing'))
        manual = t.orch.review('s1').catch((err: Error) => err.message)
    })
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
    expect(await manual).toBe('A review is already running')
    expect(t.orch.session('s1')?.reviewRounds?.[0]).not.toHaveProperty('error')
    expect(t.orch.session('s1')?.reviewRounds?.[0]).toMatchObject({ sent: 1 })
  })

  it('keeps only the latest 20 rounds', async () => {
    const old = Array.from({ length: 20 }, (_, i) => ({
      round: 1,
      startedAt: `2026-10-24T00:00:${String(i).padStart(2, '0')}.000Z`,
      files: 1,
      endedAt: '2026-10-24T00:01:00.000Z',
      error: 'The review failed: boom'
    }))
    const t = await ready({ autoReview: true }, undefined, { reviewRounds: old })
    await endTurn(t, 1)
    const rounds = t.orch.session('s1')?.reviewRounds ?? []
    expect(rounds).toHaveLength(20)
    expect(rounds[0].startedAt).toBe(old[1].startedAt)
    expect(rounds.at(-1)).toMatchObject({ sent: 1 })
  })

  it('finishes the round when its start notification fails', async () => {
    const t = await ready()
    t.deps.notify.mockImplementation((title) => {
      if (title.startsWith('Reviewing')) throw new Error('no notifications')
    })
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
    expect(t.orch.session('s1')?.reviewRounds?.[0]).not.toHaveProperty('error')
    expect(t.orch.session('s1')?.reviewRounds?.[0]).toMatchObject({ sent: 1 })
    expect(await auto(t)).toMatchObject({ rounds: 1 })
  })

  it('ends a round whose start and review both fail', async () => {
    const t = await ready()
    t.deps.notify.mockImplementation((title) => {
      if (title.startsWith('Reviewing')) throw new Error('no notifications')
    })
    t.deps.claude.print.mockRejectedValueOnce(new Error('claude crashed'))
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
    await vi.waitFor(async () => expect((await t.orch.findings('s1')).reviewing).toBe(false))
    expect(t.orch.session('s1')?.reviewRounds?.[0].error).toBe('The review failed: claude crashed')
  })

  it("doesn't notify a round start when you started typing before it", async () => {
    const t = await ready()
    let open = (): void => undefined
    const gate = new Promise<void>((r) => (open = r))
    const prs = t.deps.pullRequests.getMockImplementation()!
    t.deps.pullRequests.mockImplementationOnce(async (...args) => {
      await gate
      return prs(...args)
    })
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.pullRequests).toHaveBeenCalled())
    t.emit('s1', 'running')
    open()
    await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
    expect(titles(t).filter((x) => x.startsWith('Reviewing'))).toEqual([])
  })

  it("doesn't notify a round or its waiting proposals on a Done ticket with its session open", async () => {
    const t = await ready({ autoReview: true }, [ticket({ status: 'Done' })])
    t.deps.claude.print.mockResolvedValue(reply('medium'))
    await endTurn(t, 1)
    expect(titles(t).filter((x) => x.startsWith('Review'))).toEqual([])
  })

  it('records a round turned off and on again during its review', async () => {
    const t = await ready()
    t.deps.claude.print.mockImplementationOnce(async () => {
      await t.orch.setAutoReview('s1', false)
      await t.orch.setAutoReview('s1', true)
      return reply('high')
    })
    t.emit('s1', 'needsYou')
    await vi.waitFor(() =>
      expect(t.orch.session('s1')?.reviewRounds?.[0]).toMatchObject({
        error: 'Automatic review was turned off and on again.'
      })
    )
  })

  it('records the error of a round whose review failed', async () => {
    const t = await ready()
    t.deps.claude.print.mockRejectedValueOnce(new Error('claude crashed'))
    t.emit('s1', 'needsYou')
    await vi.waitFor(() =>
      expect(t.orch.session('s1')?.reviewRounds?.[0]).toMatchObject({
        endedAt: expect.any(String),
        error: 'The review failed: claude crashed'
      })
    )
    expect(t.orch.session('s1')?.state).toBe('needsYou')
  })

  it('records a failed review once as one redacted line of at most 300 characters', async () => {
    const t = await ready()
    t.deps.claude.print.mockResolvedValueOnce({
      stdout: '',
      stderr: `boom\n ghp_abcdefghijklmnop ${'x'.repeat(400)}`,
      code: 1
    })
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
    const error = t.orch.session('s1')?.reviewRounds?.[0].error ?? ''
    expect(error.startsWith('The review failed: boom [redacted] xxx')).toBe(true)
    expect(error).toHaveLength(300)
  })

  it('ends a round left open when Sandtable quit, and shows Needs you', async () => {
    const t = await ready({ autoReview: true }, undefined, {
      state: 'reviewing',
      reviewRounds: [{ at: 0, round: 1, startedAt: '2026-10-24T00:00:00.000Z', files: 1 }]
    })
    expect(t.orch.session('s1')?.state).toBe('needsYou')
    expect(t.orch.session('s1')?.reviewRounds).toEqual([
      {
        at: 0,
        round: 1,
        startedAt: '2026-10-24T00:00:00.000Z',
        files: 1,
        endedAt: expect.any(String),
        error: 'Sandtable quit during this review.'
      }
    ])
  })

  it('reviews when Claude ends its turn with an open pull request and sends only the High proposals', async () => {
    const t = await ready()
    expect(await auto(t)).toEqual({ rounds: 0 })
    await endTurn(t, 1)
    expect(t.deps.claude.print).toHaveBeenCalledTimes(1)
    expect(t.deps.tmux.pasteTmux).toHaveBeenCalledTimes(1)
    const text = t.deps.tmux.pasteTmux.mock.calls[0][1]
    expect(text).toContain('From an automated reviewer')
    expect(text).toContain('```\n   high 0\n   ```')
    expect(text).not.toContain('medium 1')
    const { findings } = await t.orch.findings('s1')
    expect(findings.map((f) => [f.severity, !!f.proposed, !!f.sentAt])).toEqual([
      ['high', false, true],
      ['medium', true, false]
    ])
    expect(await auto(t)).toEqual({
      rounds: 1,
      reviewed: expect.any(String),
      fingerprint: 'tree\n'
    })
    await t.orch.flush()
    expect(t.saved().sessions[0].autoReview).toEqual({
      rounds: 1,
      reviewed: expect.any(String),
      fingerprint: 'tree\n'
    })
  })

  it('notifies how many proposals wait, to open the Changes tab', async () => {
    const t = await ready()
    await endTurn(t, 1)
    const notice = t.deps.notify.mock.calls.find(([title]) => title === 'Review: shop#147')
    expect(notice?.[1]).toBe('1 review proposal waiting')
    expect(notice?.[2]).toEqual({ projectId: 'p1', ticketKey: 'octo/shop#147', tab: 'changes' })
  })

  it('does nothing while the switch is off, and existing projects stay off', async () => {
    const t = await ready({})
    expect(await t.orch.findings('s1')).not.toHaveProperty('auto')
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.board.tickets).toHaveBeenCalled())
    await settle()
    expect(t.deps.claude.print).not.toHaveBeenCalled()
    expect(t.deps.pullRequests).not.toHaveBeenCalled()
  })

  it('waits for an open pull request', async () => {
    const t = await ready()
    t.deps.pullRequests.mockResolvedValue([])
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.pullRequests).toHaveBeenCalled())
    await settle()
    expect(t.deps.claude.print).not.toHaveBeenCalled()
    expect(await auto(t)).toEqual({ rounds: 0 })
  })

  it('skips a session with no changes', async () => {
    const t = await ready()
    t.deps.git.changes.mockResolvedValue({ base: 'origin/main', files: [] })
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.git.changes).toHaveBeenCalled())
    await settle()
    expect(t.deps.claude.print).not.toHaveBeenCalled()
  })

  it("doesn't start a round while the composer holds a draft", async () => {
    const t = await ready()
    t.deps.draft.mockResolvedValue({ text: 'wait', images: [] })
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.draft).toHaveBeenCalledWith(sessionDraft('s1')))
    await settle()
    expect(t.deps.claude.print).not.toHaveBeenCalled()
  })

  it('keeps the High proposals unsent when a draft appears during the review', async () => {
    const t = await ready()
    t.deps.draft.mockResolvedValueOnce(null).mockResolvedValue({ text: 'typed', images: [] })
    await endTurn(t, 1)
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
    const { findings } = await t.orch.findings('s1')
    expect(findings.map((f) => [f.severity, !!f.proposed, !!f.sentAt])).toEqual([
      ['high', false, false],
      ['medium', true, false]
    ])
    expect(reviewNotices(t)).toEqual(['2 review proposals waiting'])
  })

  it("doesn't review while Claude asks you something", async () => {
    const t = await ready()
    t.emit('s1', 'needsYou', true)
    await vi.waitFor(() => expect(t.deps.board.tickets).toHaveBeenCalled())
    await settle()
    expect(t.deps.claude.print).not.toHaveBeenCalled()
  })

  it('keeps the High proposals unsent when Claude starts asking during the review', async () => {
    const t = await ready()
    t.deps.claude.print.mockImplementationOnce(async () => {
      t.askingFiles.add(session().eventsFile)
      return reply('high', 'low')
    })
    await endTurn(t, 1)
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
    expect((await t.orch.findings('s1')).findings.filter((f) => f.sentAt)).toEqual([])
    expect(reviewNotices(t)).toEqual(['2 review proposals waiting'])
  })

  it('reviews again only after the changes differ, and stops after a review with no High', async () => {
    const t = await ready()
    await endTurn(t, 1)
    t.emit('s1', 'running')
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.git.changes).toHaveBeenCalledTimes(3))
    await settle()
    expect(t.deps.claude.print).toHaveBeenCalledTimes(1)
    t.deps.git.changes.mockResolvedValue(diff('let i = 2'))
    t.deps.claude.print.mockResolvedValue(reply('medium'))
    await endTurn(t, 2)
    expect(await auto(t)).toMatchObject({ rounds: 2, stopped: 'clean' })
    t.deps.git.changes.mockResolvedValue(diff('let i = 3'))
    const syncs = t.deps.board.tickets.mock.calls.length
    t.emit('s1', 'running')
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.board.tickets).toHaveBeenCalledTimes(syncs + 1))
    await settle()
    expect(t.deps.claude.print).toHaveBeenCalledTimes(2)
  })

  it('stops after 3 rounds', async () => {
    const t = await ready()
    for (const round of [1, 2, 3]) {
      t.deps.git.changes.mockResolvedValue(diff(`let i = ${round}`))
      await endTurn(t, round)
    }
    expect(await auto(t)).toMatchObject({ rounds: 3, stopped: 'rounds' })
    expect(t.deps.tmux.pasteTmux).toHaveBeenCalledTimes(3)
  })

  it('turns off for the session and saves that with the session', async () => {
    const t = await ready()
    await t.orch.setAutoReview('s1', false)
    expect(await auto(t)).toEqual({ on: false, rounds: 0 })
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.board.tickets).toHaveBeenCalled())
    await settle()
    expect(t.deps.claude.print).not.toHaveBeenCalled()
    await t.orch.flush()
    expect(t.saved().sessions[0].autoReview).toEqual({ on: false, rounds: 0 })
  })

  it('turns on for one session while the project is off', async () => {
    const t = await ready({})
    await t.orch.setAutoReview('s1', true)
    expect(await auto(t)).toEqual({ on: true, rounds: 0 })
    await endTurn(t, 1)
    expect(t.deps.tmux.pasteTmux).toHaveBeenCalledTimes(1)
  })

  it('starts over when turned on again after it stopped', async () => {
    const t = await ready()
    t.deps.claude.print.mockResolvedValue(reply('medium'))
    await endTurn(t, 1)
    expect(await auto(t)).toMatchObject({ stopped: 'clean' })
    await t.orch.setAutoReview('s1', true)
    expect(await auto(t)).toEqual({ on: true, rounds: 0 })
    await endTurn(t, 1)
    expect(t.deps.claude.print).toHaveBeenCalledTimes(2)
  })

  it('stops the round when turned off during the review, leaving the proposals', async () => {
    const t = await ready()
    t.deps.claude.print.mockImplementationOnce(async () => {
      await t.orch.setAutoReview('s1', false)
      return reply('high', 'medium')
    })
    t.emit('s1', 'needsYou')
    await vi.waitFor(async () => expect((await t.orch.findings('s1')).findings).toHaveLength(2))
    await settle()
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
    expect((await t.orch.findings('s1')).findings.every((f) => f.proposed)).toBe(true)
    expect(await auto(t)).toEqual({ on: false, rounds: 0 })
    expect(t.orch.session('s1')?.reviewRounds?.[0]).toMatchObject({
      error: 'Automatic review was turned off.'
    })
  })

  it('sends only while the session still needs you', async () => {
    const t = await ready()
    t.deps.claude.print.mockImplementationOnce(async () => {
      t.emit('s1', 'running')
      return reply('high', 'medium')
    })
    t.emit('s1', 'needsYou')
    await vi.waitFor(async () => expect((await auto(t))?.rounds).toBe(1))
    await settle()
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
    expect(reviewNotices(t)).toEqual(['2 review proposals waiting'])
  })

  it("doesn't send over text typed at the terminal prompt", async () => {
    const t = await ready()
    t.deps.tmux.captureTmux.mockResolvedValue('────\n\x1b[39m❯\u00a0half a thought\n────')
    await endTurn(t, 1)
    expect(t.deps.tmux.captureTmux).toHaveBeenCalledWith(tmux, true)
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
    expect(reviewNotices(t)).toEqual(['2 review proposals waiting'])
  })

  it("doesn't send when the terminal can't be read", async () => {
    const t = await ready()
    t.deps.tmux.captureTmux.mockRejectedValue(new Error('no pane'))
    await endTurn(t, 1)
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
    expect(reviewNotices(t)).toEqual(['2 review proposals waiting'])
  })

  it('checks the terminal prompt again right before pasting', async () => {
    const t = await ready()
    t.deps.tmux.captureTmux
      .mockResolvedValueOnce('')
      .mockResolvedValue('────\n\x1b[39m❯ started typing\n────')
    await endTurn(t, 1)
    expect(t.deps.tmux.captureTmux).toHaveBeenCalledTimes(2)
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
    expect(reviewNotices(t)).toEqual(['2 review proposals waiting'])
  })

  it('counts nothing when turned off and on again during the review', async () => {
    const t = await ready()
    t.deps.claude.print.mockImplementationOnce(async () => {
      await t.orch.setAutoReview('s1', false)
      await t.orch.setAutoReview('s1', true)
      return reply('high', 'medium')
    })
    t.emit('s1', 'needsYou')
    await vi.waitFor(async () => expect((await t.orch.findings('s1')).findings).toHaveLength(2))
    await settle()
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
    expect(await auto(t)).toEqual({ on: true, rounds: 0 })
  })

  it('stops the round when the project setting is turned off during the review', async () => {
    const t = await ready()
    t.deps.claude.print.mockImplementationOnce(async () => {
      const p = (await t.orch.listProjects()).find((x) => x.id === 'p1')!
      await t.orch.saveProject({ ...p, autoReview: undefined })
      return reply('high', 'medium')
    })
    t.emit('s1', 'needsYou')
    await vi.waitFor(async () => expect((await t.orch.findings('s1')).findings).toHaveLength(2))
    await settle()
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
    expect(t.orch.session('s1')?.autoReview).toEqual({ rounds: 0 })
  })

  it('leaves the rounds as they were when the review fails', async () => {
    const t = await ready()
    t.deps.claude.print.mockRejectedValueOnce(new Error('claude crashed'))
    t.emit('s1', 'needsYou')
    await vi.waitFor(async () =>
      expect((await t.orch.findings('s1')).reviewError).toBe('claude crashed')
    )
    await settle()
    expect(await auto(t)).toEqual({ rounds: 0 })
  })

  it('marks the review it runs as automatic, and not one you start', async () => {
    const t = await ready()
    let release = (): void => undefined
    t.deps.claude.print.mockImplementation(
      () => new Promise((r) => (release = () => r(reply('medium'))))
    )
    const mine = t.orch.review('s1')
    await settle()
    expect(await t.orch.findings('s1')).not.toHaveProperty('autoReviewing')
    release()
    await mine
    t.emit('s1', 'needsYou')
    await vi.waitFor(async () => expect((await t.orch.findings('s1')).autoReviewing).toBe(true))
    release()
    await vi.waitFor(async () => expect((await auto(t))?.rounds).toBe(1))
    expect(await t.orch.findings('s1')).not.toHaveProperty('autoReviewing')
  })

  it('reviews again when only a file shown as counts changed', async () => {
    const t = await ready()
    const withBig = (added: number): Omit<RepoChanges, 'worktree'> => ({
      ...diff(),
      files: [
        ...diff().files,
        { path: 'src/big.ts', change: 'modified', added, removed: 0, hunks: [] }
      ]
    })
    t.deps.git.changes.mockResolvedValue(withBig(2_000))
    await endTurn(t, 1)
    t.deps.git.changes.mockResolvedValue(withBig(2_001))
    await endTurn(t, 2)
    expect(t.deps.claude.print).toHaveBeenCalledTimes(2)
  })

  it('keeps Done when findings apart, replaces them by criterion, and never sends them', async () => {
    const body = 'Add a toggle.\n\n## Done when\n\n- A works\n- B works'
    const t = await ready(undefined, [ticket({ body })])
    await t.orch.sync('p1')
    const answer = (...criteria: string[]): { stdout: string; stderr: string; code: number } => ({
      stdout: JSON.stringify({
        is_error: false,
        structured_output: {
          ...JSON.parse(reply('high').stdout).structured_output,
          unmet: criteria.map((c, i) => ({ criterion: c, severity: 'high', reason: `${c} ${i}` }))
        }
      }),
      stderr: '',
      code: 0
    })
    t.deps.claude.print.mockResolvedValue(answer('A works', 'B works'))
    await endTurn(t, 1)
    t.deps.git.changes.mockResolvedValue(diff('let i = 2'))
    t.deps.claude.print.mockResolvedValue(answer('A works'))
    await endTurn(t, 2)
    const all = (await t.orch.findings('s1')).findings
    expect(all.filter((f) => f.title).map((f) => [f.text, !!f.proposed, !!f.sentAt])).toEqual([
      ['B works 1', true, false],
      ['A works 0', true, false]
    ])
    expect(all.filter((f) => f.path && f.sentAt)).toHaveLength(2)
  })

  it('replaces an earlier proposal on the same lines instead of adding a copy', async () => {
    const t = await ready()
    t.deps.claude.print.mockResolvedValue(reply('high', 'medium'))
    await endTurn(t, 1)
    t.deps.git.changes.mockResolvedValue(diff('let i = 2'))
    await endTurn(t, 2)
    const proposed = (await t.orch.findings('s1')).findings.filter((f) => f.proposed)
    expect(proposed).toHaveLength(1)
    expect(reviewNotices(t)).toEqual(['1 review proposal waiting', '1 review proposal waiting'])
  })

  it('counts an unsent High from an earlier round as waiting', async () => {
    const t = await ready()
    t.deps.tmux.captureTmux.mockResolvedValueOnce('────\n\x1b[39m❯\u00a0typed\n────')
    await endTurn(t, 1)
    t.deps.git.changes.mockResolvedValue(diff('let i = 2'))
    t.deps.claude.print.mockResolvedValue(reply('high'))
    await endTurn(t, 2)
    expect(t.deps.tmux.pasteTmux).toHaveBeenCalledTimes(1)
    expect(reviewNotices(t)).toEqual(['2 review proposals waiting', '1 review proposal waiting'])
  })

  it("keeps an earlier round's undecided proposals", async () => {
    const t = await ready()
    await endTurn(t, 1)
    t.deps.git.changes.mockResolvedValue({
      ...diff(),
      files: [...diff().files, { ...diff('let j = 1').files[0], path: 'src/b.ts' }]
    })
    t.deps.claude.print.mockResolvedValue({
      stdout: JSON.stringify({
        is_error: false,
        structured_output: {
          findings: [{ path: 'src/b.ts', start: 1, end: 1, severity: 'low', reason: 'low b' }]
        }
      }),
      stderr: '',
      code: 0
    })
    await endTurn(t, 2)
    const proposed = (await t.orch.findings('s1')).findings.filter((f) => f.proposed)
    expect(proposed.map((f) => f.text)).toEqual(['medium 1', 'low b'])
  })

  it("doesn't review a capped session", async () => {
    const t = await ready({ autoReview: true }, undefined, { capped: true })
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.board.tickets).toHaveBeenCalled())
    await settle()
    expect(t.deps.claude.print).not.toHaveBeenCalled()
  })

  it('waits while a review you started runs', async () => {
    const t = await ready()
    let release = (): void => undefined
    t.deps.claude.print.mockImplementationOnce(
      () => new Promise((r) => (release = () => r(reply('medium'))))
    )
    const mine = t.orch.review('s1')
    await settle()
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.board.tickets).toHaveBeenCalled())
    await settle()
    release()
    await mine
    await settle()
    expect(t.deps.claude.print).toHaveBeenCalledTimes(1)
    expect(await auto(t)).toEqual({ rounds: 0 })
  })

  it('refuses a switch value that is not on or off, and sessions without a ticket or worktree', async () => {
    const t = await ready()
    await expect(t.orch.setAutoReview('s1', 'yes' as unknown as boolean)).rejects.toThrow()
    t.orch.session('s1')!.removedAt = '2026-10-24T12:00:00.000Z'
    await expect(t.orch.setAutoReview('s1', true)).rejects.toThrow()
    const u = await ready({}, undefined, { ticketKey: undefined })
    await expect(u.orch.setAutoReview('s1', true)).rejects.toThrow()
    expect(u.orch.session('s1')).not.toHaveProperty('autoReview')
  })

  const withPr = (t: ReturnType<typeof setup>): void =>
    void t.deps.pullRequests.mockResolvedValue([pr])

  it('adds failing checks and threads after a sync, unchecked, at most once each, and sends none', async () => {
    const t = await ready()
    withPr(t)
    const before = t.deps.pullRequests.mock.calls.length
    await t.orch.sync('p1')
    await vi.waitFor(async () => expect((await t.orch.findings('s1')).findings).toHaveLength(2))
    expect(t.deps.pullRequests).toHaveBeenCalledTimes(before + 1)
    const [check, thread] = (await t.orch.findings('s1')).findings
    expect([check.source, check.ref, thread.source, thread.ref]).toEqual([
      'check',
      '501',
      'thread',
      'T_1'
    ])
    expect([check.checked, thread.checked]).toEqual([false, false])
    await t.orch.removeFinding('s1', check.id)
    const reads = t.deps.pullRequests.mock.calls.length
    await t.orch.sync('p1')
    await vi.waitFor(() => expect(t.deps.pullRequests).toHaveBeenCalledTimes(reads + 1))
    await settle()
    expect((await t.orch.findings('s1')).findings).toEqual([thread])
    expect(t.deps.failedLog).toHaveBeenCalledTimes(1)
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
    await t.orch.flush()
    expect(t.saved().sessions[0].autoReview?.added).toEqual(['check:501', 'thread:T_1'])
  })

  const fileWork = (): boolean =>
    process.getActiveResourcesInfo().some((r) => r.startsWith('FS') || r === 'CloseReq')
  const syncOnce = async (t: ReturnType<typeof setup>): Promise<void> => {
    await settle()
    const reads = t.deps.pullRequests.mock.calls.length
    await t.orch.sync('p1')
    await vi.waitFor(() => expect(t.deps.pullRequests).toHaveBeenCalledTimes(reads + 1))
    await settle()
    await vi.waitFor(() => expect(fileWork()).toBe(false))
    await settle()
  }
  const conflicting: PullRequestState = {
    ...pr,
    stage: 'conflicts',
    mergeable: 'CONFLICTING',
    checks: [],
    threads: []
  }
  const cleared: PullRequestState = { ...conflicting, stage: 'open', mergeable: 'MERGEABLE' }
  const failing: PullRequestState = {
    ...pr,
    repo: 'octo/api',
    checks: [{ name: 'test', state: 'failing', jobId: 701 }],
    threads: []
  }
  const conflictsOf = async (t: ReturnType<typeof setup>): Promise<Finding[]> =>
    (await t.orch.findings('s1')).findings

  it('adds one conflict finding per conflict, and again after it clears and returns', async () => {
    const t = await ready()
    t.deps.pullRequests.mockResolvedValue([conflicting])
    await syncOnce(t)
    const [first] = await conflictsOf(t)
    expect(first).toMatchObject({ source: 'conflict', title: 'octo/shop#12', checked: false })
    expect(first.text).toMatch(/rebase/)
    await t.orch.removeFinding('s1', first.id)
    await syncOnce(t)
    expect(await conflictsOf(t)).toEqual([])
    t.deps.pullRequests.mockResolvedValue([cleared])
    await syncOnce(t)
    expect(t.orch.session('s1')?.autoReview?.added).toEqual([])
    t.deps.pullRequests.mockResolvedValue([conflicting])
    await syncOnce(t)
    const [second] = await conflictsOf(t)
    expect(second.source).toBe('conflict')
    expect(second.ref).not.toBe(first.ref)
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
  })

  it("doesn't add a deleted conflict again after you turn automatic review off and on", async () => {
    const t = await ready()
    t.deps.pullRequests.mockResolvedValue([conflicting])
    await syncOnce(t)
    await t.orch.removeFinding('s1', (await conflictsOf(t))[0].id)
    await t.orch.setAutoReview('s1', false)
    await t.orch.setAutoReview('s1', true)
    await syncOnce(t)
    expect(await conflictsOf(t)).toEqual([])
  })

  it('keeps an unsent conflict finding when the conflict clears, and adds no second one when it returns', async () => {
    const t = await ready()
    t.deps.pullRequests.mockResolvedValue([conflicting])
    await syncOnce(t)
    const [first] = await conflictsOf(t)
    t.deps.pullRequests.mockResolvedValue([cleared])
    await syncOnce(t)
    expect(await conflictsOf(t)).toEqual([first])
    t.deps.pullRequests.mockResolvedValue([conflicting])
    await syncOnce(t)
    expect(await conflictsOf(t)).toEqual([first])
    await t.orch.removeFinding('s1', first.id)
    await syncOnce(t)
    expect(await conflictsOf(t)).toEqual([])
  })

  it("doesn't count a draft or unknown mergeable state as a cleared conflict", async () => {
    const t = await ready()
    t.deps.pullRequests.mockResolvedValue([conflicting])
    await syncOnce(t)
    await t.orch.removeFinding('s1', (await conflictsOf(t))[0].id)
    t.deps.pullRequests.mockResolvedValue([{ ...conflicting, stage: 'open' }])
    await syncOnce(t)
    t.deps.pullRequests.mockResolvedValue([{ ...conflicting, stage: 'open', mergeable: 'UNKNOWN' }])
    await syncOnce(t)
    t.deps.pullRequests.mockResolvedValue([conflicting])
    await syncOnce(t)
    expect(await conflictsOf(t)).toEqual([])
  })

  const conflictSent = (t: ReturnType<typeof setup>): boolean =>
    t.deps.tmux.pasteTmux.mock.calls.some(([, text]) => text.includes('conflicts with its base'))

  it('sends a conflict to a quiet session in an Autopilot project, one time', async () => {
    const t = await ready({ autoReview: true, autopilot: true }, undefined, { state: 'needsYou' })
    t.deps.pullRequests.mockResolvedValue([conflicting])
    await syncOnce(t)
    expect(conflictSent(t)).toBe(true)
    expect((await conflictsOf(t))[0].sentAt).toBeDefined()
    await syncOnce(t)
    expect(t.deps.tmux.pasteTmux).toHaveBeenCalledTimes(1)
  })

  it.each<
    [string, Partial<Project>, Partial<SessionRecord>, (t: ReturnType<typeof setup>) => void]
  >([
    ['outside an Autopilot project', { autoReview: true }, { state: 'needsYou' }, () => undefined],
    [
      'while Claude asks',
      { autoReview: true, autopilot: true },
      { state: 'needsYou' },
      (t) => void t.askingFiles.add(session().eventsFile)
    ],
    [
      'while the session is capped',
      { autoReview: true, autopilot: true },
      { state: 'needsYou', capped: true },
      () => undefined
    ],
    [
      'while Claude works',
      { autoReview: true, autopilot: true },
      { state: 'running' },
      () => undefined
    ],
    [
      'after the rounds stopped at the cap',
      { autoReview: true, autopilot: true },
      { state: 'needsYou', autoReview: { on: true, rounds: 3, stopped: 'rounds' } },
      () => undefined
    ],
    [
      'while the composer holds a draft',
      { autoReview: true, autopilot: true },
      { state: 'needsYou' },
      (t) => t.deps.draft.mockResolvedValue({ text: 'wait', images: [] })
    ],
    [
      'while the terminal prompt holds text',
      { autoReview: true, autopilot: true },
      { state: 'needsYou' },
      (t) => t.deps.tmux.captureTmux.mockResolvedValue('────\n\x1b[39m❯ typed\n────')
    ]
  ])("doesn't send a conflict or a failing check %s", async (_, over, own, arrange) => {
    const t = await ready(over, undefined, own)
    arrange(t)
    t.deps.pullRequests.mockResolvedValue([conflicting, failing])
    await syncOnce(t)
    expect(await conflictsOf(t)).toHaveLength(2)
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
  })

  it('sends a failing check with its log to a quiet session in an Autopilot project, one time', async () => {
    const t = await ready({ autoReview: true, autopilot: true }, undefined, { state: 'needsYou' })
    t.deps.pullRequests.mockResolvedValue([pr])
    await syncOnce(t)
    await syncOnce(t)
    expect(t.deps.tmux.pasteTmux).toHaveBeenCalledTimes(1)
    expect(t.deps.tmux.pasteTmux.mock.calls[0][1]).toContain('Error: expected 1')
    expect(t.deps.tmux.pasteTmux.mock.calls[0][1]).not.toContain('automated reviewer')
    const found = await conflictsOf(t)
    expect(found.find((f) => f.source === 'check')?.sentAt).toBeDefined()
    expect(found.find((f) => f.source === 'thread')?.sentAt).toBeUndefined()
  })

  it('sends failing checks at most 3 times per session', async () => {
    const t = await ready({ autoReview: true, autopilot: true }, undefined, { state: 'needsYou' })
    for (const jobId of [601, 602, 603, 604]) {
      t.deps.pullRequests.mockResolvedValue([
        { ...failing, checks: [{ name: 'test', state: 'failing', jobId }] }
      ])
      await syncOnce(t)
    }
    expect(t.deps.tmux.pasteTmux).toHaveBeenCalledTimes(3)
    await t.orch.setAutoReview('s1', false)
    await t.orch.setAutoReview('s1', true)
    t.deps.pullRequests.mockResolvedValue([
      { ...conflicting, checks: [{ name: 'test', state: 'failing', jobId: 605 }] }
    ])
    await syncOnce(t)
    expect(t.deps.tmux.pasteTmux).toHaveBeenCalledTimes(4)
    expect(conflictSent(t)).toBe(true)
    expect(t.deps.tmux.pasteTmux.mock.calls[3][1]).not.toContain('This check failed.')
  })

  it("doesn't count a held send toward the failing-check limit", async () => {
    const t = await ready({ autoReview: true, autopilot: true }, undefined, { state: 'needsYou' })
    t.deps.draft.mockResolvedValue({ text: 'wait', images: [] })
    t.deps.pullRequests.mockResolvedValue([failing])
    await syncOnce(t)
    t.deps.draft.mockResolvedValue(null)
    for (const jobId of [601, 602, 603]) {
      t.deps.pullRequests.mockResolvedValue([
        { ...failing, checks: [{ name: 'test', state: 'failing', jobId }] }
      ])
      await syncOnce(t)
    }
    expect(t.deps.tmux.pasteTmux).toHaveBeenCalledTimes(3)
  })

  it("leaves a failing check whose log couldn't be read for you to send", async () => {
    const t = await ready({ autoReview: true, autopilot: true }, undefined, { state: 'needsYou' })
    t.deps.failedLog.mockRejectedValue(new Error('rate limited'))
    t.deps.pullRequests.mockResolvedValue([failing])
    await syncOnce(t)
    expect(await conflictsOf(t)).toHaveLength(1)
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
  })

  it("doesn't send a failing check while a review round is pending", async () => {
    const t = await ready({ autoReview: true, autopilot: true }, undefined, { state: 'needsYou' })
    t.deps.git.changes.mockImplementation(() => new Promise(() => undefined))
    t.emit('s1', 'running')
    t.emit('s1', 'needsYou')
    await vi.waitFor(() => expect(t.deps.git.changes).toHaveBeenCalled())
    t.deps.pullRequests.mockResolvedValue([failing])
    await syncOnce(t)
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
  })

  it('sends the conflicts of several pull requests in one message, without the reviewer caution', async () => {
    const t = await ready({ autoReview: true, autopilot: true }, undefined, { state: 'needsYou' })
    t.deps.pullRequests.mockResolvedValue([conflicting, { ...conflicting, repo: 'octo/api' }])
    await syncOnce(t)
    expect(t.deps.tmux.pasteTmux).toHaveBeenCalledTimes(1)
    const text = t.deps.tmux.pasteTmux.mock.calls[0][1]
    expect(text).toContain('octo/api#12')
    expect(text).not.toContain('automated reviewer')
  })

  it('sends a conflict again after it clears and returns', async () => {
    const t = await ready({ autoReview: true, autopilot: true }, undefined, { state: 'needsYou' })
    t.deps.pullRequests.mockResolvedValue([conflicting])
    await syncOnce(t)
    t.deps.pullRequests.mockResolvedValue([cleared])
    await syncOnce(t)
    t.deps.pullRequests.mockResolvedValue([conflicting])
    await syncOnce(t)
    expect(t.deps.tmux.pasteTmux).toHaveBeenCalledTimes(2)
  })

  it('reads the pull requests again for a sync that arrives while an earlier read runs', async () => {
    const t = await ready({ autoReview: true, autopilot: true }, undefined, { state: 'needsYou' })
    await settle()
    const reads = t.deps.pullRequests.mock.calls.length
    let release = (): void => undefined
    t.deps.pullRequests.mockImplementationOnce(
      () => new Promise((r) => (release = () => r([conflicting])))
    )
    t.deps.pullRequests.mockResolvedValue([conflicting])
    await t.orch.sync('p1')
    await vi.waitFor(() => expect(t.deps.pullRequests).toHaveBeenCalledTimes(reads + 1))
    await t.orch.sync('p1')
    await settle()
    release()
    await vi.waitFor(() => expect(t.deps.pullRequests).toHaveBeenCalledTimes(reads + 2))
  })

  it('sends a held conflict at a later sync after the session is quiet', async () => {
    const t = await ready({ autoReview: true, autopilot: true }, undefined, { state: 'needsYou' })
    t.deps.draft.mockResolvedValue({ text: 'wait', images: [] })
    t.deps.pullRequests.mockResolvedValue([conflicting])
    await syncOnce(t)
    expect(t.deps.tmux.pasteTmux).not.toHaveBeenCalled()
    t.deps.draft.mockResolvedValue(null)
    await syncOnce(t)
    expect(conflictSent(t)).toBe(true)
  })

  it('adds a conflict finding for each conflicting pull request', async () => {
    const t = await ready()
    t.deps.pullRequests.mockResolvedValue([conflicting, { ...conflicting, repo: 'octo/api' }])
    await syncOnce(t)
    expect((await conflictsOf(t)).map((f) => f.title)).toEqual(['octo/shop#12', 'octo/api#12'])
  })

  it('pastes only the High proposal after a sync added pull request findings', async () => {
    const t = await ready()
    withPr(t)
    await t.orch.sync('p1')
    await vi.waitFor(async () => expect((await t.orch.findings('s1')).findings).toHaveLength(2))
    await endTurn(t, 1)
    const text = t.deps.tmux.pasteTmux.mock.calls[0][1]
    expect(text).toContain('high 0')
    expect(text).not.toContain('Off by one.')
    expect(text).not.toContain('check failed')
  })

  it('adds pull request findings on a ticket from any tracker', async () => {
    const t = await ready({ autoReview: true }, [ticket({ prStage: null })])
    withPr(t)
    await t.orch.sync('p1')
    await vi.waitFor(async () => expect((await t.orch.findings('s1')).findings).toHaveLength(2))
  })

  it('adds pull request findings for a session turned on while the project is off', async () => {
    const t = await ready({})
    withPr(t)
    await t.orch.setAutoReview('s1', true)
    await t.orch.sync('p1')
    await vi.waitFor(async () => expect((await t.orch.findings('s1')).findings).toHaveLength(2))
  })

  it('adds nothing when turned off while a pull request finding is read', async () => {
    const t = await ready()
    withPr(t)
    t.deps.failedLog.mockImplementationOnce(async () => {
      await t.orch.setAutoReview('s1', false)
      return 'log'
    })
    await t.orch.sync('p1')
    await vi.waitFor(() => expect(t.deps.failedLog).toHaveBeenCalled())
    await settle()
    expect((await t.orch.findings('s1')).findings).toEqual([])
    expect(t.orch.session('s1')?.autoReview?.added).toBeUndefined()
  })

  it('leaves a check you added by hand, without its log and sent, as it is', async () => {
    const t = await ready()
    withPr(t)
    t.deps.failedLog.mockRejectedValueOnce(new Error('rate limited'))
    const mine = await t.orch.addCheck('s1', 'octo/shop', 501, 'test')
    await t.orch.sendFindings('s1', [mine.id])
    const sent = (await t.orch.findings('s1')).findings.find((f) => f.id === mine.id)
    await t.orch.sync('p1')
    await vi.waitFor(async () => expect((await t.orch.findings('s1')).findings).toHaveLength(2))
    await settle()
    expect((await t.orch.findings('s1')).findings.find((f) => f.source === 'check')).toEqual(sent)
    expect(t.deps.failedLog).toHaveBeenCalledTimes(1)
  })

  it('adds no pull request findings when off, turned off, finished, or the session has no branch', async () => {
    for (const [over, own] of [
      [{}, {}],
      [{ autoReview: true }, { autoReview: { on: false, rounds: 0 } }],
      [{ autoReview: true }, { branch: undefined }],
      [{ autoReview: true }, { state: 'finished' }]
    ] as const) {
      const t = await ready(over, undefined, own)
      withPr(t)
      t.deps.pullRequests.mockClear()
      await t.orch.sync('p1')
      await settle()
      expect(t.deps.pullRequests).not.toHaveBeenCalled()
    }
  })

  describe('plan limit', () => {
    const NOW = new Date('2026-10-24T12:00:00.000Z').getTime()
    const limited = (
      resetsAt: number | undefined,
      own: Partial<SessionRecord> = {}
    ): Partial<SessionRecord> => ({
      state: 'limitReached' as const,
      stop: { message: "You've hit your limit", ...(resetsAt !== undefined && { resetsAt }) },
      ...own
    })
    const continues = (t: ReturnType<typeof setup>): number =>
      t.deps.tmux.pasteTmux.mock.calls.filter(([, text]) => text === LIMIT_CONTINUE).length
    const autopilot: Partial<Project> = { autoReview: true, autopilot: true }

    it('asks Claude to continue once, 2 minutes after the limit resets', async () => {
      const t = await ready(autopilot, undefined, limited(NOW - 120_000), [])
      await syncOnce(t)
      expect(continues(t)).toBe(1)
      await syncOnce(t)
      expect(continues(t)).toBe(1)
      await t.orch.flush()
      expect(t.saved().sessions[0].continuedFor).toBe(NOW - 120_000)
    })

    it("doesn't ask a session without a ticket to continue", async () => {
      const t = await ready(
        autopilot,
        undefined,
        limited(NOW - 120_000, { ticketKey: undefined }),
        []
      )
      await t.orch.sync('p1')
      await settle()
      await settle()
      expect(continues(t)).toBe(0)
    })

    it("doesn't type into a send already under way", async () => {
      const t = await ready(
        autopilot,
        undefined,
        limited(NOW - 120_000, { stop: { message: 'later' } }),
        []
      )
      const f = await t.orch.addFinding('s1', { source: 'you', text: 'Fix it' })
      let release = (): void => undefined
      t.deps.tmux.pasteTmux.mockImplementationOnce(() => new Promise<void>((r) => (release = r)))
      const sent = t.orch.sendFindings('s1', [f.id])
      await vi.waitFor(() => expect(t.deps.tmux.pasteTmux).toHaveBeenCalledTimes(1))
      t.orch.session('s1')!.stop = { message: 'limit', resetsAt: NOW - 120_000 }
      await syncOnce(t)
      release()
      await sent
      expect(continues(t)).toBe(0)
    })

    it('asks without Automatic review', async () => {
      const t = await ready({ autopilot: true }, undefined, limited(NOW - 120_000), [])
      await t.orch.sync('p1')
      await vi.waitFor(() => expect(continues(t)).toBe(1))
    })

    it('asks again after a later limit resets', async () => {
      const t = await ready(
        autopilot,
        undefined,
        limited(NOW - 600_000, { continuedFor: NOW - 900_000 }),
        []
      )
      await syncOnce(t)
      expect(continues(t)).toBe(1)
    })

    const chosen: Partial<Project> = { autoReview: true, continueAfterLimit: true }

    type Blocked = [
      string,
      Partial<Project>,
      Partial<SessionRecord>,
      (t: ReturnType<typeof setup>) => void
    ]
    const blocked = (over: Partial<Project>): Blocked[] => [
      ['before 2 minutes pass', over, limited(NOW - 60_000), () => undefined],
      [
        'without a reset time',
        over,
        limited(undefined, { continuedFor: NOW - 900_000 }),
        () => undefined
      ],
      ['at an API error', over, { ...limited(NOW - 120_000), state: 'apiError' }, () => undefined],
      [
        'while the session is capped',
        over,
        limited(NOW - 120_000, { capped: true }),
        () => undefined
      ],
      [
        'while Claude asks',
        over,
        limited(NOW - 120_000),
        (t) => void t.askingFiles.add(session().eventsFile)
      ],
      [
        'while the composer holds a draft',
        over,
        limited(NOW - 120_000),
        (t) => t.deps.draft.mockResolvedValue({ text: 'wait', images: [] })
      ],
      [
        'while the terminal prompt holds text',
        over,
        limited(NOW - 120_000),
        (t) => t.deps.tmux.captureTmux.mockResolvedValue('────\n\x1b[39m❯ typed\n────')
      ]
    ]
    it.each<Blocked>([
      ...blocked(autopilot),
      ...blocked(chosen).map(([name, ...rest]): Blocked => [
        `${name}, with the setting on`,
        ...rest
      ]),
      [
        'outside an Autopilot project',
        { autoReview: true },
        limited(NOW - 120_000),
        () => undefined
      ],
      [
        'when the session turned it off',
        chosen,
        limited(NOW - 120_000, { continueAfterLimit: false }),
        () => undefined
      ]
    ])("doesn't ask Claude to continue %s", async (_, over, own, arrange) => {
      const t = await ready(over, undefined, { ...own, stop: { message: 'later' } }, [])
      arrange(t)
      t.orch.session('s1')!.stop = own.stop
      await syncOnce(t)
      expect(continues(t)).toBe(0)
    })

    it.each<[string, Partial<Project>, Partial<SessionRecord>]>([
      ['the session turns it on', { autoReview: true }, { continueAfterLimit: true }],
      ['the project turns it on', chosen, {}],
      ['the session has no ticket', chosen, { ticketKey: undefined }],
      ['the session is a routine run', chosen, { ticketKey: undefined, routineId: 'r1' }],
      ['Autopilot runs it, whatever the session chose', autopilot, { continueAfterLimit: false }]
    ])('continues once when %s', async (_, over, own) => {
      const t = await ready(over, undefined, limited(NOW - 120_000, own), [])
      await vi.waitFor(() => expect(continues(t)).toBe(1))
      await t.orch.sync('p1')
      await settle()
      expect(continues(t)).toBe(1)
    })

    const timed = async (...args: Parameters<typeof ready>): Promise<ReturnType<typeof setup>> => {
      const t = await ready(...args)
      onTestFinished(() => t.orch.stop())
      return t
    }

    it('continues from the 30 s check, without a sync', async () => {
      const t = await timed({ continueAfterLimit: true }, undefined, limited(NOW), [])
      t.orch.watch(null, false)
      t.deps.now.mockReturnValue(new Date(NOW + 119_000))
      await vi.advanceTimersByTimeAsync(30_000)
      await settle()
      expect(continues(t)).toBe(0)
      t.deps.now.mockReturnValue(new Date(NOW + 120_000))
      await vi.advanceTimersByTimeAsync(30_000)
      await vi.waitFor(() => expect(continues(t)).toBe(1))
      await vi.advanceTimersByTimeAsync(30_000)
      await settle()
      expect(continues(t)).toBe(1)
    })

    it('leaves Autopilot to its syncs', async () => {
      const t = await timed({ autopilot: true }, undefined, limited(NOW), [])
      t.deps.now.mockReturnValue(new Date(NOW + 120_000))
      await vi.advanceTimersByTimeAsync(30_000)
      await settle()
      expect(continues(t)).toBe(0)
      await t.orch.sync('p1')
      await vi.waitFor(() => expect(continues(t)).toBe(1))
    })

    it('saves the choice, and continues a limit that has already reset', async () => {
      const t = await timed({}, undefined, limited(NOW - 600_000), [])
      await vi.advanceTimersByTimeAsync(30_000)
      await settle()
      expect(continues(t)).toBe(0)
      await t.orch.setContinueAfterLimit('s1', true)
      await t.orch.flush()
      const saved = t.saved().sessions[0]
      expect(saved.continueAfterLimit).toBe(true)
      const again = await timed({}, undefined, { ...saved }, [])
      await vi.advanceTimersByTimeAsync(30_000)
      await vi.waitFor(() => expect(continues(again)).toBe(1))
    })

    it('stops when you turn it off while it checks the prompt', async () => {
      const t = await timed({}, undefined, limited(NOW - 600_000), [])
      let drafted: (d: null) => void = () => undefined
      t.deps.draft.mockImplementationOnce(() => new Promise((r) => (drafted = r)))
      await t.orch.setContinueAfterLimit('s1', true)
      await vi.advanceTimersByTimeAsync(30_000)
      await vi.waitFor(() => expect(t.deps.draft).toHaveBeenCalled())
      await t.orch.setContinueAfterLimit('s1', false)
      drafted(null)
      await settle()
      expect(continues(t)).toBe(0)
    })

    it.each<[string, Partial<SessionRecord>]>([
      ['starts working', { state: 'running' }],
      ['reaches its cap', { capped: true }]
    ])('stops when the session %s while it checks the prompt', async (_, change) => {
      const t = await timed({}, undefined, limited(NOW - 600_000), [])
      let drafted: (d: null) => void = () => undefined
      t.deps.draft.mockImplementationOnce(() => new Promise((r) => (drafted = r)))
      await t.orch.setContinueAfterLimit('s1', true)
      await vi.advanceTimersByTimeAsync(30_000)
      await vi.waitFor(() => expect(t.deps.draft).toHaveBeenCalled())
      Object.assign(t.orch.session('s1')!, change)
      drafted(null)
      await settle()
      expect(continues(t)).toBe(0)
    })

    it('keeps the old choice when the save fails', async () => {
      const t = await ready({}, undefined, limited(NOW), [])
      t.deps.store.save.mockRejectedValueOnce(new Error('disk full'))
      await expect(t.orch.setContinueAfterLimit('s1', true)).rejects.toThrow('disk full')
      expect(t.orch.session('s1')!.continueAfterLimit).toBeUndefined()
    })

    it('refuses a choice that is not a boolean, or for a removed worktree', async () => {
      const t = await ready({}, undefined, {
        removedAt: '2026-10-24T11:00:00.000Z',
        state: 'finished'
      })
      await expect(t.orch.setContinueAfterLimit('s1', 'yes' as unknown as boolean)).rejects.toThrow(
        'Not a valid setting'
      )
      await expect(t.orch.setContinueAfterLimit('s1', true)).rejects.toThrow(
        'The worktree was removed'
      )
    })
  })

  describe('stalled', () => {
    const autopilot: Partial<Project> = { autopilot: true }
    const sync = async (t: ReturnType<typeof setup>, ms: number): Promise<void> => {
      t.deps.now.mockReturnValue(new Date(Date.parse('2026-10-24T12:00:00.000Z') + ms))
      await t.orch.sync('p1').catch(() => undefined)
      await settle()
    }
    const stalled = async (
      over: Partial<Project> = autopilot,
      own: Partial<SessionRecord> = {},
      prs?: PullRequestState[],
      tickets?: Ticket[]
    ): Promise<ReturnType<typeof setup>> => {
      const t = await ready(over, tickets, { state: 'needsYou', ...own }, prs)
      await sync(t, 0)
      await sync(t, 600_000)
      return t
    }
    const told = (t: ReturnType<typeof setup>): unknown[][] =>
      t.deps.notify.mock.calls.filter(([title]) => title === 'Stalled: shop#147')

    it('stalls a session 10 minutes into Needs you and notifies one time', async () => {
      const t = await stalled()
      expect(t.orch.session('s1')!.stall).toEqual({
        since: '2026-10-24T12:00:00.000Z',
        reason: 'No activity for 10 minutes',
        next: 'Open the session to see where it stands.'
      })
      await sync(t, 900_000)
      expect(told(t)).toEqual([
        ['Stalled: shop#147', 'No activity for 10 minutes', expect.anything()]
      ])
      await t.orch.flush()
      expect(t.saved().sessions[0].stall?.reason).toBe('No activity for 10 minutes')
    })

    it("doesn't stall before 10 minutes", async () => {
      const t = await ready(autopilot, undefined, { state: 'needsYou' })
      await sync(t, 0)
      await sync(t, 599_000)
      expect(t.orch.session('s1')!.stall).toEqual({ since: '2026-10-24T12:00:00.000Z' })
      expect(told(t)).toEqual([])
    })

    it('names the reason when Claude asks', async () => {
      const t = await ready(autopilot, undefined, { state: 'needsYou' })
      t.askingFiles.add(t.orch.session('s1')!.eventsFile)
      await sync(t, 0)
      await sync(t, 600_000)
      expect(t.orch.session('s1')!.stall).toMatchObject({
        reason: 'Claude asks you something',
        next: 'Answer in the session.'
      })
    })

    it.each<[string, Partial<SessionRecord>, string]>([
      ['the session is capped', { capped: true }, 'The session reached its token cap'],
      [
        'the review stopped at the cap',
        { autoReview: { on: true, rounds: 3, stopped: 'rounds' } },
        'The review stopped after 3 rounds'
      ]
    ])('names the reason when %s', async (_, own, reason) => {
      const t = await stalled({ autopilot: true, autoReview: true }, own)
      expect(t.orch.session('s1')!.stall?.reason).toBe(reason)
    })

    it.each([
      ['tree\n', "Claude didn't change the code after the review's High finding"],
      ['tree2\n', 'No activity for 10 minutes']
    ])(
      'names a declined High finding only while the code is unchanged (%s)',
      async (tree, reason) => {
        const t = await ready({ autopilot: true, autoReview: true }, undefined, {
          state: 'needsYou',
          autoReview: { on: true, rounds: 1, fingerprint: 'tree\n', declined: 'tree\n' }
        })
        t.deps.fingerprint.mockResolvedValue(tree)
        await sync(t, 0)
        await sync(t, 600_000)
        await vi.waitFor(() => expect(t.orch.session('s1')!.stall?.reason).toBe(reason))
      }
    )

    it('stalls on a failed sync and names its error', async () => {
      const t = await ready(autopilot, undefined, { state: 'needsYou' })
      await sync(t, 0)
      t.deps.board.tickets.mockRejectedValue(new Error('API rate limit exceeded'))
      await sync(t, 600_000)
      expect(t.orch.session('s1')!.stall).toMatchObject({
        reason: "Sandtable can't sync: API rate limit exceeded",
        next: 'Autopilot does nothing until a sync works.'
      })
    })

    it.each<
      [
        string,
        Partial<Project>,
        Partial<SessionRecord>,
        PullRequestState[] | undefined,
        Ticket[] | undefined
      ]
    >([
      ['outside an Autopilot project', {}, {}, undefined, undefined],
      [
        'with a pending check',
        autopilot,
        {},
        [{ ...pr, checks: [{ name: 'test', state: 'pending' }], threads: [] }],
        undefined
      ],
      [
        'after its pull request merged',
        autopilot,
        { mergedAt: '2026-10-24T11:00:00Z' },
        undefined,
        undefined
      ],
      ['with its ticket in Done', autopilot, {}, undefined, [ticket({ status: 'Done' })]]
    ])("doesn't stall %s", async (_, over, own, prs, tickets) => {
      const t = await stalled(over, own, prs, tickets)
      expect(t.orch.session('s1')!.stall?.reason).toBeUndefined()
      expect(told(t)).toEqual([])
    })

    it('counts the 10 minutes from the end of a review round', async () => {
      const t = await ready({ autopilot: true, autoReview: true }, undefined, { state: 'needsYou' })
      const later = new Date('2026-10-24T12:09:00.000Z')
      t.deps.claude.print.mockImplementation(async () => {
        t.deps.now.mockReturnValue(later)
        return reply()
      })
      await endTurn(t, 1)
      expect(t.orch.session('s1')!.stall).toEqual({ since: later.toISOString() })
    })

    it('clears the stall when the session runs again', async () => {
      const t = await stalled()
      t.emit('s1', 'running')
      expect(t.orch.session('s1')!.stall).toBeUndefined()
      t.emit('s1', 'needsYou')
      expect(t.orch.session('s1')!.stall).toEqual({ since: '2026-10-24T12:10:00.000Z' })
    })
  })

  describe('pull request gate', () => {
    const gated = async (
      own: Partial<SessionRecord> = {},
      over: Partial<Project> = {}
    ): Promise<{ t: ReturnType<typeof setup>; deny: (push?: boolean) => void }> => {
      const eventsFile = join(tempDir('st-gate-'), 'e.jsonl')
      writeFileSync(eventsFile, '')
      const t = await ready({ autoReview: true, ...over }, undefined, { eventsFile, ...own }, [])
      t.deps.claude.print.mockResolvedValue(reply())
      return {
        t,
        deny: (push = false) =>
          appendFileSync(eventsFile, GATE_EVENT + '\n' + (push ? GATE_PUSH_EVENT + '\n' : ''))
      }
    }
    const gateOf = (t: ReturnType<typeof setup>): string | null => {
      const file = join(t.dataDir, 'settings', 's1.gate')
      return existsSync(file) ? readFileSync(file, 'utf8') : null
    }
    const gateState = async (t: ReturnType<typeof setup>): Promise<FindingsState['gate']> =>
      (await t.orch.findings('s1')).gate
    const proposalIds = async (t: ReturnType<typeof setup>): Promise<string[]> =>
      (await t.orch.findings('s1')).findings.filter((f) => f.proposed).map((f) => f.id)
    const nextBatch = async (t: ReturnType<typeof setup>): Promise<void> => {
      t.emit('s1', 'running')
      t.emit('s1', 'needsYou')
      await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[1]?.endedAt).toBeDefined())
      await settle()
      expect((await auto(t))?.rounds).toBe(1)
    }

    it("writes the current gate script before it fingerprints a session it didn't start", async () => {
      const { t, deny } = await gated()
      writeFileSync(join(t.dataDir, 'gate.sh'), 'old')
      deny()
      await endTurn(t, 1)
      await vi.waitFor(() => expect(t.deps.fingerprint).toHaveBeenCalled())
      expect(readFileSync(join(t.dataDir, 'gate.sh'), 'utf8')).toBe(GATE_SCRIPT)
    })

    it('opens after a clean round', async () => {
      const { t, deny } = await gated()
      deny()
      await endTurn(t, 1)
      await vi.waitFor(async () => expect(await gateState(t)).toBe('open'))
      expect(gateOf(t)).toBe('tree\n')
      expect(t.deps.fingerprint).toHaveBeenCalledWith(
        join(t.dataDir, 'gate.sh'),
        [['', t.orch.session('s1')!.worktrees[0]]],
        false
      )
    })

    it("doesn't run a round or fingerprint without a gate event or a pull request", async () => {
      const { t } = await gated()
      t.emit('s1', 'running')
      t.emit('s1', 'needsYou')
      await settle()
      expect(t.deps.claude.print).not.toHaveBeenCalled()
      expect(t.deps.fingerprint).not.toHaveBeenCalled()
      expect(gateOf(t)).toBeNull()
    })

    it('stays closed and held while a proposal waits, and opens after you dismiss it', async () => {
      const { t, deny } = await gated()
      t.deps.claude.print.mockResolvedValue(reply('medium'))
      deny()
      await endTurn(t, 1)
      expect(gateOf(t)).toBeNull()
      expect(await gateState(t)).toBe('held')
      await t.orch.removeFinding('s1', (await proposalIds(t))[0])
      expect(gateOf(t)).toBe('tree\n')
      expect(await gateState(t)).toBe('open')
    })

    it('opens after you keep the last proposal', async () => {
      const { t, deny } = await gated()
      t.deps.claude.print.mockResolvedValue(reply('low'))
      deny()
      await endTurn(t, 1)
      await t.orch.updateFinding('s1', (await proposalIds(t))[0], { kept: true })
      expect(gateOf(t)).toBe('tree\n')
    })

    it("stays closed while a High finding is unsent, and opens once it's sent", async () => {
      const { t, deny } = await gated()
      t.deps.claude.print.mockResolvedValue(reply('high'))
      t.deps.tmux.pasteTmux.mockRejectedValueOnce(new Error('tmux paste-buffer failed'))
      deny()
      await endTurn(t, 1)
      expect(gateOf(t)).toBeNull()
      const high = (await t.orch.findings('s1')).findings[0]
      expect(high.sentAt).toBeUndefined()
      await t.orch.sendFindings('s1', [high.id])
      expect(gateOf(t)).toBe('tree\n')
    })

    it('closes when the files change after it opened', async () => {
      const { t, deny } = await gated()
      deny()
      await endTurn(t, 1)
      t.deps.fingerprint.mockResolvedValue('tree2\n')
      t.emit('s1', 'running')
      t.emit('s1', 'needsYou')
      await vi.waitFor(() => expect(gateOf(t)).toBeNull())
    })

    it('runs another round for changed files on a gate event, clearing a clean stop', async () => {
      const { t, deny } = await gated()
      deny()
      await endTurn(t, 1)
      expect((await auto(t))?.stopped).toBe('clean')
      t.deps.fingerprint.mockResolvedValue('tree2\n')
      deny()
      await nextBatch(t)
      expect(t.deps.claude.print).toHaveBeenCalledTimes(2)
      expect(gateOf(t)).toBe('tree2\n')
    })

    it('reviews the fix for a denied push whose round sent a High, without another push', async () => {
      const { t, deny } = await gated()
      t.deps.claude.print.mockResolvedValueOnce(reply('high'))
      deny(true)
      await endTurn(t, 1)
      await vi.waitFor(async () =>
        expect((await t.orch.findings('s1')).findings[0]?.sentAt).toBeDefined()
      )
      t.deps.fingerprint.mockResolvedValue('tree2\n')
      t.emit('s1', 'running')
      t.emit('s1', 'needsYou')
      await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[1]?.endedAt).toBeDefined())
      expect((await auto(t))?.rounds).toBe(2)
      await vi.waitFor(() => expect(gateOf(t)).toBe('tree2\n'))
    })

    const DECLINED =
      "Claude waits for you: it didn't change the code after the review's High finding"
    const declines = (t: ReturnType<typeof setup>): unknown[][] =>
      t.deps.notify.mock.calls.filter(([, body]) => body === DECLINED)
    const highRound = async (t: ReturnType<typeof setup>, rounds = 1): Promise<void> => {
      await endTurn(t, rounds)
      await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[rounds - 1]?.sent).toBe(1))
    }
    const turn = async (t: ReturnType<typeof setup>): Promise<void> => {
      t.emit('s1', 'running')
      t.emit('s1', 'needsYou')
      const size = statSync(t.orch.session('s1')!.eventsFile).size
      await vi.waitFor(async () => expect((await auto(t))?.gateFrom).toBe(size))
      await settle()
    }

    it("doesn't review again after a High round when the files didn't change, and tells you one time", async () => {
      const { t, deny } = await gated()
      t.deps.claude.print.mockResolvedValueOnce(reply('high'))
      deny(true)
      await highRound(t)
      await turn(t)
      await turn(t)
      expect(t.deps.claude.print).toHaveBeenCalledTimes(1)
      expect(declines(t)).toEqual([['Review: shop#147', DECLINED, expect.anything()]])
      expect((await auto(t))?.declined).toBe('tree\n')
      expect((await auto(t))?.rounds).toBe(1)
    })

    it('stalls an Autopilot session with the declined High finding as the reason', async () => {
      const { t, deny } = await gated({}, { autopilot: true })
      t.deps.claude.print.mockResolvedValueOnce(reply('high'))
      deny(true)
      await highRound(t)
      await turn(t)
      const since = t.orch.session('s1')!.stall!.since
      t.deps.now.mockReturnValue(new Date(Date.parse(since) + 600_000))
      await t.orch.sync('p1').catch(() => undefined)
      await vi.waitFor(() =>
        expect(t.orch.session('s1')!.stall).toEqual({
          since,
          reason: "Claude didn't change the code after the review's High finding",
          next: 'If you accept the code, tell Claude to go ahead. Or record your decision in the ticket, and turn Automatic review off and on to review it again.'
        })
      )
      expect(t.deps.notify).toHaveBeenCalledWith(
        'Stalled: shop#147',
        "Claude didn't change the code after the review's High finding",
        expect.anything()
      )
    })

    it('tells you when Claude declines a High from a denied pull request command', async () => {
      const { t, deny } = await gated()
      t.deps.claude.print.mockResolvedValueOnce(reply('high'))
      deny()
      await highRound(t)
      await turn(t)
      expect(declines(t)).toHaveLength(1)
    })

    it("doesn't call it declined when the High proposals waited unsent", async () => {
      const { t, deny } = await gated()
      t.deps.claude.print.mockResolvedValueOnce(reply('high'))
      t.deps.tmux.captureTmux.mockResolvedValue('────\n\x1b[39m❯ typed\n────')
      deny(true)
      await endTurn(t, 1)
      expect(t.orch.session('s1')?.reviewRounds?.[0]?.sent).toBe(0)
      await turn(t)
      expect(declines(t)).toEqual([])
    })

    it('notifies again for a decline after a round on changed code', async () => {
      const { t, deny } = await gated()
      t.deps.claude.print.mockResolvedValue(reply('high'))
      deny(true)
      await highRound(t)
      await turn(t)
      t.deps.fingerprint.mockResolvedValue('tree2\n')
      deny(true)
      await highRound(t, 2)
      await turn(t)
      expect(declines(t)).toHaveLength(2)
      expect((await auto(t))?.declined).toBe('tree2\n')
    })

    it("doesn't run a round on a gate event for files it already reviewed", async () => {
      const { t, deny } = await gated()
      deny()
      await endTurn(t, 1)
      deny()
      t.emit('s1', 'running')
      t.emit('s1', 'needsYou')
      await settle()
      expect(t.deps.claude.print).toHaveBeenCalledTimes(1)
      expect(declines(t)).toEqual([])
      expect(gateOf(t)).toBe('tree\n')
    })

    it('never clears a rounds stop, so the gate stays closed at the cap', async () => {
      const { t, deny } = await gated({
        autoReview: { on: true, rounds: 3, stopped: 'rounds', fingerprint: 'old\n' }
      })
      deny()
      t.emit('s1', 'running')
      t.emit('s1', 'needsYou')
      await settle()
      await vi.waitFor(async () => expect(await gateState(t)).toBe('capped'))
      expect(t.deps.claude.print).not.toHaveBeenCalled()
      expect(gateOf(t)).toBeNull()
    })

    it('tells you one time when a push is denied after the rounds stopped at the cap', async () => {
      const { t, deny } = await gated({
        autoReview: { on: true, rounds: 3, stopped: 'rounds', fingerprint: 'old\n' }
      })
      const told = (): unknown[][] =>
        t.deps.notify.mock.calls.filter(
          ([, body]) => body === 'The push waits for you: the review stopped after 3 rounds'
        )
      deny(true)
      for (let turn = 0; turn < 2; turn++) {
        t.emit('s1', 'running')
        t.emit('s1', 'needsYou')
        await settle()
        await vi.waitFor(() => expect(told()).toHaveLength(1))
      }
      expect(told()[0][0]).toBe('Review: shop#147')
    })

    it("says why it can't check the files, and runs no round, when the fingerprint fails", async () => {
      const { t, deny } = await gated()
      t.deps.fingerprint.mockResolvedValue('')
      deny()
      t.emit('s1', 'needsYou')
      await vi.waitFor(async () =>
        expect((await t.orch.findings('s1')).reviewError).toBe(GATE_UNCHECKED)
      )
      expect(t.deps.claude.print).not.toHaveBeenCalled()
      expect(gateOf(t)).toBeNull()
    })

    it('still sees a gate event after a quiet turn end', async () => {
      const { t, deny } = await gated()
      t.emit('s1', 'running')
      t.emit('s1', 'needsYou')
      await vi.waitFor(() => expect(titles(t)).toContain('Needs you: shop#147'))
      deny()
      await endTurn(t, 1)
      await vi.waitFor(() => expect(gateOf(t)).toBe('tree\n'))
    })

    it('runs the round a draft skipped for a blocked push at the next sync after it clears', async () => {
      const { t, deny } = await gated({}, { autopilot: true })
      t.deps.draft.mockResolvedValue({ text: 'wait', images: [] })
      deny(true)
      t.emit('s1', 'running')
      t.emit('s1', 'needsYou')
      await vi.waitFor(() => expect(t.deps.draft).toHaveBeenCalledWith(sessionDraft('s1')))
      await settle()
      expect(t.deps.claude.print).not.toHaveBeenCalled()
      t.deps.draft.mockResolvedValue(null)
      await syncOnce(t)
      await vi.waitFor(async () => expect((await auto(t))?.rounds).toBe(1))
    })

    it('runs the round again at the next sync after a failed round for a blocked push', async () => {
      const { t, deny } = await gated({}, { autopilot: true })
      t.deps.claude.print.mockResolvedValueOnce({ stdout: '', stderr: 'limit', code: 1 })
      deny(true)
      t.emit('s1', 'running')
      t.emit('s1', 'needsYou')
      await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
      await settle()
      await syncOnce(t)
      await vi.waitFor(() => expect(t.deps.claude.print).toHaveBeenCalledTimes(2))
    })

    it('runs the round again at the next sync after Sandtable quit during a round for a blocked push', async () => {
      const { t, deny } = await gated({}, { autopilot: true })
      held(t)
      deny(true)
      t.emit('s1', 'running')
      t.emit('s1', 'needsYou')
      await vi.waitFor(() => expect(t.deps.claude.print).toHaveBeenCalled())
      await t.orch.flush()
      const s = t.saved().sessions[0]
      const again = await gated(
        {
          state: s.state,
          eventsFile: s.eventsFile,
          autoReview: s.autoReview,
          reviewRounds: s.reviewRounds
        },
        { autopilot: true }
      )
      await syncOnce(again.t)
      await vi.waitFor(() => expect(again.t.deps.claude.print).toHaveBeenCalled())
    })

    it("doesn't retry a skipped round at a sync outside an Autopilot project", async () => {
      const { t, deny } = await gated()
      t.deps.draft.mockResolvedValue({ text: 'wait', images: [] })
      deny()
      t.emit('s1', 'running')
      t.emit('s1', 'needsYou')
      await vi.waitFor(() => expect(t.deps.draft).toHaveBeenCalledWith(sessionDraft('s1')))
      t.deps.draft.mockResolvedValue(null)
      await syncOnce(t)
      await new Promise((r) => setTimeout(r, 100))
      expect(t.deps.claude.print).not.toHaveBeenCalled()
    })

    it('runs a round for a push blocked during the last round at the next sync after it', async () => {
      const { t, deny } = await gated({}, { autopilot: true })
      const release = held(t)
      deny(true)
      t.emit('s1', 'running')
      t.emit('s1', 'needsYou')
      await vi.waitFor(() => expect(t.deps.claude.print).toHaveBeenCalledTimes(1))
      t.deps.fingerprint.mockResolvedValue('tree2\n')
      deny(true)
      t.emit('s1', 'running')
      t.emit('s1', 'needsYou')
      await settle()
      release()
      await vi.waitFor(async () => expect((await auto(t))?.rounds).toBe(1))
      await settle()
      expect(t.deps.claude.print).toHaveBeenCalledTimes(1)
      await syncOnce(t)
      await vi.waitFor(() => expect(t.deps.claude.print).toHaveBeenCalledTimes(2))
    })

    it('reads no pull requests and runs no round at a sync without a blocked push', async () => {
      const { t } = await gated({ state: 'needsYou' }, { autopilot: true })
      await syncOnce(t)
      const reads = t.deps.pullRequests.mock.calls.length
      await syncOnce(t)
      await settle()
      expect(t.deps.pullRequests).toHaveBeenCalledTimes(reads + 1)
      expect(t.deps.claude.print).not.toHaveBeenCalled()
    })

    it('starts a new batch at round 1 for a push blocked after a clean stop at the cap', async () => {
      const { t, deny } = await gated({
        autoReview: { on: true, rounds: 3, stopped: 'clean', fingerprint: 'old\n' }
      })
      const release = held(t)
      deny(true)
      t.emit('s1', 'running')
      t.emit('s1', 'needsYou')
      await vi.waitFor(() => expect(t.deps.claude.print).toHaveBeenCalled())
      expect(await gateState(t)).toBe('held')
      release()
      await vi.waitFor(async () => expect(await gateState(t)).toBe('open'))
      expect(t.orch.session('s1')?.reviewRounds?.map((r) => r.round)).toEqual([1])
      expect(await auto(t)).toMatchObject({ rounds: 1, stopped: 'clean' })
    })

    it('stays closed after a failed round', async () => {
      const { t, deny } = await gated()
      t.deps.claude.print.mockResolvedValue({ stdout: '', stderr: 'boom', code: 1 })
      deny()
      t.emit('s1', 'needsYou')
      await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].error).toBeDefined())
      await settle()
      expect(gateOf(t)).toBeNull()
    })

    it('opens when the switch turns off, even during a round, and closes when it turns on', async () => {
      const { t, deny } = await gated()
      const release = held(t)
      deny()
      t.emit('s1', 'needsYou')
      await vi.waitFor(() => expect(t.deps.claude.print).toHaveBeenCalled())
      await t.orch.setAutoReview('s1', false)
      expect(gateOf(t)).toBe('open')
      release()
      await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
      await settle()
      expect(gateOf(t)).toBe('open')
      await t.orch.setAutoReview('s1', true)
      expect(gateOf(t)).toBeNull()
    })

    it("doesn't say Claude can open the pull request when nothing was held", async () => {
      const { t } = await gated()
      t.deps.pullRequests.mockResolvedValue([{ ...pr, checks: [], threads: [] }])
      await endTurn(t, 1)
      await vi.waitFor(() => expect(gateOf(t)).toBe('tree\n'))
      expect(await gateState(t)).toBeUndefined()
    })

    it("says why a held pull request can't be reviewed", async () => {
      const { t, deny } = await gated()
      t.deps.git.changes.mockRejectedValue(new Error('no origin HEAD'))
      deny()
      t.emit('s1', 'needsYou')
      await vi.waitFor(async () =>
        expect((await t.orch.findings('s1')).reviewError).toBe('no origin HEAD')
      )
      expect(await gateState(t)).toBe('held')
    })

    const asks = (t: ReturnType<typeof setup>): number =>
      t.deps.tmux.pasteTmux.mock.calls.filter(([, text]) => text.includes(PR_ASK)).length
    const autopilot = { autopilot: true as const }

    it('asks Claude to open the pull request once in an Autopilot project after the gate opens', async () => {
      const { t, deny } = await gated({}, autopilot)
      deny()
      await endTurn(t, 1)
      await vi.waitFor(() => expect(gateOf(t)).toBe('tree\n'))
      await syncOnce(t)
      expect(asks(t)).toBe(1)
      await syncOnce(t)
      expect(asks(t)).toBe(1)
      await t.orch.flush()
      expect(t.saved().sessions[0].autoReview?.prAsked).toBe(true)
    })

    it("doesn't ask again after the switch turns off and on", async () => {
      const { t, deny } = await gated({}, autopilot)
      deny()
      await endTurn(t, 1)
      await syncOnce(t)
      await t.orch.setAutoReview('s1', false)
      await t.orch.setAutoReview('s1', true)
      await syncOnce(t)
      await vi.waitFor(() => expect(gateOf(t)).toBe('tree\n'))
      await syncOnce(t)
      expect(t.orch.session('s1')?.autoReview?.prAsked).toBe(true)
      expect(asks(t)).toBe(1)
    })

    it('keeps Medium and Low proposals unchecked in an Autopilot project, so the gate opens', async () => {
      const { t, deny } = await gated({}, autopilot)
      t.deps.claude.print.mockResolvedValue(reply('medium', 'low'))
      deny()
      await endTurn(t, 1)
      await vi.waitFor(() => expect(gateOf(t)).toBe('tree\n'))
      const kept = (await t.orch.findings('s1')).findings
      expect(kept.map((f) => [f.severity, f.proposed, f.checked, f.sentAt])).toEqual([
        ['medium', undefined, false, undefined],
        ['low', undefined, false, undefined]
      ])
      await syncOnce(t)
      expect(asks(t)).toBe(1)
    })

    it('asks at a later sync when the first one finds a draft in the composer', async () => {
      const { t, deny } = await gated({}, autopilot)
      deny()
      await endTurn(t, 1)
      t.deps.draft.mockResolvedValue({ text: 'wait', images: [] })
      await syncOnce(t)
      expect(asks(t)).toBe(0)
      t.deps.draft.mockResolvedValue(null)
      await syncOnce(t)
      expect(asks(t)).toBe(1)
    })

    it.each<[string, Partial<Project>, (t: ReturnType<typeof setup>) => void]>([
      ['outside an Autopilot project', {}, () => undefined],
      ['while the session is capped', autopilot, (t) => void (t.orch.session('s1')!.capped = true)],
      [
        'while the terminal prompt holds text',
        autopilot,
        (t) => t.deps.tmux.captureTmux.mockResolvedValue('────\n\x1b[39m❯ typed\n────')
      ],
      [
        'when a pull request is already open',
        autopilot,
        (t) => t.deps.pullRequests.mockResolvedValue([{ ...pr, checks: [], threads: [] }])
      ],
      [
        'while Claude asks',
        autopilot,
        (t) => void t.askingFiles.add(t.orch.session('s1')!.eventsFile)
      ]
    ])("doesn't ask Claude to open the pull request %s", async (_, over, arrange) => {
      const { t, deny } = await gated({}, over)
      deny()
      await endTurn(t, 1)
      arrange(t)
      await syncOnce(t)
      expect(asks(t)).toBe(0)
    })

    it("doesn't ask after the rounds stop at the cap, even with the gate open", async () => {
      const { t } = await gated(
        {
          state: 'needsYou',
          autoReview: { on: true, rounds: 3, stopped: 'rounds', fingerprint: 'tree\n' }
        },
        autopilot
      )
      await syncOnce(t)
      expect(asks(t)).toBe(0)
    })

    it("doesn't ask after the session's pull request closes or merges", async () => {
      const { t } = await gated({}, autopilot)
      t.deps.pullRequests.mockResolvedValue([{ ...pr, checks: [], threads: [] }])
      await endTurn(t, 1)
      await syncOnce(t)
      t.deps.pullRequests.mockResolvedValue([])
      await syncOnce(t)
      expect(gateOf(t)).toBe('tree\n')
      expect(asks(t)).toBe(0)
    })

    const pushes = (t: ReturnType<typeof setup>): number =>
      t.deps.tmux.pasteTmux.mock.calls.filter(([, text]) => text.includes(PUSH_ASK)).length
    const pushGated = async (
      own: Partial<SessionRecord> = {},
      over: Partial<Project> = autopilot
    ): Promise<{ t: ReturnType<typeof setup>; deny: () => void }> => {
      const g = await gated(own, over)
      g.t.deps.pullRequests.mockResolvedValue([{ ...pr, checks: [], threads: [] }])
      return { t: g.t, deny: () => g.deny(true) }
    }

    it('asks Claude to push once per reviewed fingerprint after a clean gated round with an open pull request', async () => {
      const { t, deny } = await pushGated()
      deny()
      await endTurn(t, 1)
      await vi.waitFor(() => expect(gateOf(t)).toBe('tree\n'))
      await t.orch.flush()
      expect(t.saved().sessions[0].autoReview?.pushWanted).toBe('tree\n')
      await syncOnce(t)
      expect(pushes(t)).toBe(1)
      await syncOnce(t)
      expect(pushes(t)).toBe(1)
      expect(asks(t)).toBe(0)
      await t.orch.flush()
      expect(t.saved().sessions[0].autoReview?.pushWanted).toBeUndefined()
      t.deps.fingerprint.mockResolvedValue('tree2\n')
      deny()
      await nextBatch(t)
      await vi.waitFor(() => expect(gateOf(t)).toBe('tree2\n'))
      await syncOnce(t)
      expect(pushes(t)).toBe(2)
    })

    it("doesn't ask Claude to push after a clean round a denied pull request command started", async () => {
      const { t, deny } = await gated({}, autopilot)
      t.deps.pullRequests.mockResolvedValue([{ ...pr, checks: [], threads: [] }])
      deny()
      await endTurn(t, 1)
      await vi.waitFor(() => expect(gateOf(t)).toBe('tree\n'))
      await t.orch.flush()
      expect(t.saved().sessions[0].autoReview?.pushWanted).toBeUndefined()
      await syncOnce(t)
      expect(pushes(t)).toBe(0)
    })

    it("doesn't ask Claude to push after a round no push started", async () => {
      const { t } = await pushGated()
      await endTurn(t, 1)
      await vi.waitFor(() => expect(gateOf(t)).toBe('tree\n'))
      await syncOnce(t)
      expect(pushes(t)).toBe(0)
    })

    it.each([
      ['push', true],
      ['pull request command', false]
    ])(
      'asks for the pull request again after a clean round for a later denied %s, when none opened',
      async (_, push) => {
        const { t, deny } = await gated({}, autopilot)
        deny(push)
        await endTurn(t, 1)
        await syncOnce(t)
        expect(asks(t)).toBe(1)
        t.deps.fingerprint.mockResolvedValue('tree2\n')
        deny(push)
        await nextBatch(t)
        await vi.waitFor(() => expect(gateOf(t)).toBe('tree2\n'))
        await syncOnce(t)
        expect(asks(t)).toBe(2)
        await syncOnce(t)
        expect(asks(t)).toBe(2)
        expect(pushes(t)).toBe(0)
        await t.orch.flush()
        expect(t.saved().sessions[0].autoReview?.pushWanted).toBeUndefined()
      }
    )

    it("doesn't ask Claude to push after asking it to open the pull request", async () => {
      const { t, deny } = await gated({}, autopilot)
      deny()
      await endTurn(t, 1)
      await syncOnce(t)
      expect(asks(t)).toBe(1)
      t.deps.pullRequests.mockResolvedValue([{ ...pr, checks: [], threads: [] }])
      await syncOnce(t)
      expect(pushes(t)).toBe(0)
    })

    it.each<[string, Partial<Project>, (t: ReturnType<typeof setup>) => void]>([
      ['outside an Autopilot project', {}, () => undefined],
      [
        'while the composer holds a draft',
        autopilot,
        (t) => t.deps.draft.mockResolvedValue({ text: 'wait', images: [] })
      ],
      [
        'while Claude asks',
        autopilot,
        (t) => void t.askingFiles.add(t.orch.session('s1')!.eventsFile)
      ]
    ])("doesn't ask Claude to push %s", async (_, over, arrange) => {
      const { t, deny } = await pushGated({}, over)
      deny()
      await endTurn(t, 1)
      arrange(t)
      await syncOnce(t)
      expect(pushes(t)).toBe(0)
    })

    describe('merging', () => {
      const ready: PullRequestState = {
        ...pr,
        stage: 'readyToMerge',
        checks: [{ name: 'test', state: 'passing' }],
        threads: []
      }
      const reviewed = async (
        over: Partial<Project> = autopilot,
        prs: PullRequestState[] = [ready],
        own: Partial<SessionRecord> = {},
        tree = 'tree\n'
      ): Promise<ReturnType<typeof setup>> => {
        const { t } = await gated(own, over)
        t.deps.fingerprint.mockResolvedValue(tree)
        t.deps.autoMerge.mockResolvedValue({ method: 'rebase', base: 'main', auto: false })
        t.deps.pullRequests.mockResolvedValue(prs)
        await endTurn(t, 1)
        await vi.waitFor(() => expect(gateOf(t)).toBe(tree))
        return t
      }
      const merges = (t: ReturnType<typeof setup>): unknown[][] =>
        t.deps.mergePullRequest.mock.calls
      const at = (t: ReturnType<typeof setup>, ms: number): void =>
        void t.deps.now.mockReturnValue(new Date(Date.parse('2026-10-24T12:00:00.000Z') + ms))
      const slowWorktree = (t: ReturnType<typeof setup>): void =>
        void t.deps.fingerprint.mockImplementation(async () => {
          for (let i = 0; i < 20; i++) await stat(t.dataDir)
          return 'tree\n'
        })
      const settled = async (t: ReturnType<typeof setup>, sync = syncOnce): Promise<void> => {
        await sync(t)
        at(t, 120_000)
        await sync(t)
      }

      it('merges a ready pull request once per head, at a sync 2 minutes after it first looked ready', async () => {
        const t = await reviewed()
        slowWorktree(t)
        await syncOnce(t)
        expect(merges(t)).toHaveLength(0)
        at(t, 119_000)
        await syncOnce(t)
        expect(merges(t)).toHaveLength(0)
        at(t, 120_000)
        await syncOnce(t)
        expect(t.deps.autoMerge).toHaveBeenLastCalledWith('octo/shop')
        expect(merges(t)).toEqual([['octo/shop', 12, 'rebase', 'c0ffee']])
        await t.orch.flush()
        expect(t.saved().sessions[0].autoReview?.mergeTried).toBe('c0ffee')
        at(t, 600_000)
        await syncOnce(t)
        at(t, 720_000)
        await syncOnce(t)
        expect(merges(t)).toHaveLength(1)
      })

      const pushedMore = async (
        over: Partial<PullRequestState> = {},
        project: Partial<Project> = autopilot
      ): Promise<ReturnType<typeof setup>> => {
        const t = await reviewed(project)
        t.deps.fingerprint.mockResolvedValue('tree2\n')
        t.deps.pullRequests.mockResolvedValue([{ ...ready, tree: 'tree2', head: 'f00d', ...over }])
        return t
      }
      const reviews = (t: ReturnType<typeof setup>): number => t.deps.claude.print.mock.calls.length

      it('reviews a pull request whose files changed after a clean round, then merges it', async () => {
        const t = await pushedMore()
        await syncOnce(t)
        await vi.waitFor(() => expect(gateOf(t)).toBe('tree2\n'))
        expect(reviews(t)).toBe(2)
        expect(merges(t)).toHaveLength(0)
        expect((await auto(t))?.rounds).toBe(1)
        await settled(t)
        expect(merges(t)).toEqual([['octo/shop', 12, 'rebase', 'f00d']])
        expect(reviews(t)).toBe(2)
      })

      it('reviews the changed pull request even when its diff reads the same, as after a merge of the base branch', async () => {
        const t = await pushedMore()
        const { reviewed: hash } = (await auto(t))!
        await syncOnce(t)
        await vi.waitFor(() => expect(gateOf(t)).toBe('tree2\n'))
        expect((await auto(t))?.reviewed).toBe(hash)
        expect(reviews(t)).toBe(2)
      })

      it('reviews a changed pull request one time per head commit while files keep changing', async () => {
        const t = await pushedMore()
        let log = 0
        t.deps.fingerprint.mockImplementation(async (_script, _trees, tracked) =>
          tracked ? 'tree2\n' : `log${log++}\n`
        )
        await syncOnce(t)
        await vi.waitFor(() => expect(reviews(t)).toBe(2))
        await syncOnce(t)
        await syncOnce(t)
        expect(reviews(t)).toBe(2)
      })

      it('merges a pull request whose files went back to the reviewed ones while a draft held the round', async () => {
        const t = await pushedMore()
        t.deps.draft.mockResolvedValue({ text: 'wait', images: [] })
        await syncOnce(t)
        t.deps.draft.mockResolvedValue(null)
        t.deps.fingerprint.mockResolvedValue('tree\n')
        t.deps.pullRequests.mockResolvedValue([{ ...ready, head: 'back' }])
        await settled(t)
        expect(merges(t)).toEqual([['octo/shop', 12, 'rebase', 'back']])
        expect(reviews(t)).toBe(1)
      })

      it('stops after 3 failed reviews of a changed pull request and says so', async () => {
        const t = await pushedMore()
        t.deps.claude.print.mockResolvedValue({ stdout: '', stderr: 'limit', code: 1 })
        for (let i = 0; i < 5; i++) await syncOnce(t)
        expect(reviews(t)).toBe(4)
        at(t, 600_000)
        await syncOnce(t)
        await vi.waitFor(() =>
          expect(t.orch.session('s1')!.stall?.reason).toBe(
            "The review of the pull request's changes failed 3 times"
          )
        )
        expect(merges(t)).toHaveLength(0)
      })

      it('merges a pull request whose files went back to the reviewed ones after a failed round', async () => {
        const t = await pushedMore()
        t.deps.claude.print.mockResolvedValue({ stdout: '', stderr: 'limit', code: 1 })
        await syncOnce(t)
        await vi.waitFor(() => expect(reviews(t)).toBe(2))
        t.deps.fingerprint.mockResolvedValue('tree\n')
        t.deps.pullRequests.mockResolvedValue([{ ...ready, head: 'back' }])
        await settled(t)
        expect(merges(t)).toEqual([['octo/shop', 12, 'rebase', 'back']])
      })

      it('counts failed reviews for the current head commit only', async () => {
        const t = await pushedMore()
        t.deps.claude.print.mockResolvedValueOnce({ stdout: '', stderr: 'limit', code: 1 })
        t.deps.claude.print.mockResolvedValueOnce({ stdout: '', stderr: 'limit', code: 1 })
        for (let i = 0; i < 3; i++) await syncOnce(t)
        await vi.waitFor(() => expect(gateOf(t)).toBe('tree2\n'))
        t.deps.fingerprint.mockResolvedValue('tree3\n')
        t.deps.pullRequests.mockResolvedValue([{ ...ready, tree: 'tree3', head: 'beef' }])
        t.deps.draft.mockResolvedValue({ text: 'wait', images: [] })
        await syncOnce(t)
        at(t, 1_200_000)
        await syncOnce(t)
        await vi.waitFor(() =>
          expect(t.orch.session('s1')!.stall?.reason).toBe(
            "The pull request has changes that the review hasn't read"
          )
        )
      })

      it.each<[string, Partial<SessionRecord>]>([
        ['after the rounds stopped at the cap', { autoReview: { rounds: 3, stopped: 'rounds' } }],
        [
          'after a round failed in a batch that found a High',
          {
            autoReview: { rounds: 2 },
            reviewRounds: [
              {
                round: 3,
                startedAt: '2026-10-24T11:00:00.000Z',
                endedAt: '2026-10-24T11:01:00.000Z',
                files: 1,
                error: 'The review failed: limit'
              }
            ]
          }
        ]
      ])("doesn't restart the round count for a changed pull request %s", async (_, own) => {
        const autoReview = { ...own.autoReview!, reviewed: 'old', fingerprint: 'old\n' }
        const { t } = await gated({ state: 'needsYou', ...own, autoReview }, autopilot)
        t.deps.autoMerge.mockResolvedValue({ method: 'rebase', base: 'main', auto: false })
        t.deps.pullRequests.mockResolvedValue([ready])
        await settled(t)
        expect(reviews(t)).toBe(0)
        expect((await auto(t))?.rounds).toBe(autoReview.rounds)
      })

      it('drops the unread reason when the pull request closes', async () => {
        const t = await pushedMore()
        t.deps.draft.mockResolvedValue({ text: 'wait', images: [] })
        await syncOnce(t)
        t.deps.pullRequests.mockResolvedValue([])
        await syncOnce(t)
        at(t, 600_000)
        await syncOnce(t)
        await vi.waitFor(() =>
          expect(t.orch.session('s1')!.stall?.reason).toBe('No activity for 10 minutes')
        )
      })

      it.each<[string, Partial<PullRequestState>, string]>([
        ['against another base whose files match the worktree', { base: 'dev' }, 'tree2\n'],
        ["while the worktree's files can't be read", {}, '']
      ])("doesn't say the files differ for a pull request %s", async (_, over, files) => {
        const t = await pushedMore(over)
        t.deps.fingerprint.mockResolvedValue(files)
        await settled(t)
        expect(reviewNotices(t).join()).not.toContain("Can't merge")
      })

      it('waits 2 minutes at Needs you before it says the files differ', async () => {
        const t = await reviewed()
        t.deps.fingerprint.mockResolvedValue('dirty\n')
        t.emit('s1', 'running')
        await settled(t)
        t.emit('s1', 'needsYou')
        await settle()
        await syncOnce(t)
        expect(reviewNotices(t).join()).not.toContain("Can't merge")
      })

      it("doesn't say the changes are unread when a High from their review waits unsent", async () => {
        const t = await pushedMore()
        t.deps.claude.print.mockImplementation(async () => {
          t.deps.draft.mockResolvedValue({ text: 'wait', images: [] })
          return reply('high')
        })
        await syncOnce(t)
        await vi.waitFor(() => expect(reviews(t)).toBe(2))
        at(t, 600_000)
        await syncOnce(t)
        await vi.waitFor(() => expect(t.orch.session('s1')!.stall?.reason).toBeDefined())
        expect(t.orch.session('s1')!.stall?.reason).not.toContain("hasn't read")
      })

      it.each([
        ['a changed file the push left out', 'tree2'],
        ['a file that appeared after the reviewed push', 'tree']
      ])('names %s as the reason nothing merges', async (_, tree) => {
        const t = await reviewed(autopilot, [{ ...ready, tree }])
        t.deps.fingerprint.mockResolvedValue('dirty\n')
        let ms = 0
        await vi.waitFor(
          async () => {
            at(t, (ms += 120_000))
            await syncOnce(t)
            expect(reviewNotices(t)).toContain(
              "Can't merge octo/shop#12: the worktree's files differ from the pushed commit"
            )
          },
          { timeout: 4000 }
        )
        expect(reviews(t)).toBe(1)
      })

      it('runs the round for a changed pull request at a later sync after a draft held it back', async () => {
        const t = await pushedMore()
        t.deps.draft.mockResolvedValue({ text: 'wait', images: [] })
        await syncOnce(t)
        expect(reviews(t)).toBe(1)
        at(t, 600_000)
        await syncOnce(t)
        await vi.waitFor(() =>
          expect(t.orch.session('s1')!.stall?.reason).toBe(
            "The pull request has changes that the review hasn't read"
          )
        )
        t.deps.draft.mockResolvedValue(null)
        await syncOnce(t)
        await vi.waitFor(() => expect(gateOf(t)).toBe('tree2\n'))
        expect(reviews(t)).toBe(2)
      })

      it('sends a High from the review of a changed pull request, and tells you when Claude leaves the code', async () => {
        const t = await pushedMore()
        t.deps.claude.print.mockResolvedValue(reply('high'))
        const pasted = t.deps.tmux.pasteTmux.mock.calls.length
        await syncOnce(t)
        await vi.waitFor(() => expect(t.deps.tmux.pasteTmux.mock.calls.length).toBe(pasted + 1))
        await settled(t)
        expect(merges(t)).toHaveLength(0)
        t.emit('s1', 'running')
        t.emit('s1', 'needsYou')
        await vi.waitFor(() =>
          expect(reviewNotices(t)).toContain(
            "Claude waits for you: it didn't change the code after the review's High finding"
          )
        )
        expect(reviews(t)).toBe(2)
      })

      it.each<
        [string, Partial<PullRequestState>, Partial<Project>, (t: ReturnType<typeof setup>) => void]
      >([
        ['outside an Autopilot project', {}, {}, () => undefined],
        ["whose files aren't the worktree's", { tree: 'other' }, autopilot, () => undefined],
        ["in another repo than the ticket's", { repo: 'octo/api' }, autopilot, () => undefined],
        ["against another branch than the repo's default", { base: 'dev' }, autopilot, () => {}],
        [
          'that nothing merges automatically',
          {},
          autopilot,
          (t) => t.deps.autoMerge.mockResolvedValue({ problem: 'Needs push access' })
        ],
        [
          "when GitHub's auto-merge merges it",
          {},
          autopilot,
          (t) => t.deps.autoMerge.mockResolvedValue({ method: 'rebase', base: 'main', auto: true })
        ],
        ['while Claude works', {}, autopilot, (t) => t.emit('s1', 'running')],
        [
          "when the worktree's files can't be read",
          {},
          autopilot,
          (t) => t.deps.fingerprint.mockResolvedValue('')
        ]
      ])("doesn't review a changed pull request %s", async (_, pull, over, arrange) => {
        const t = await pushedMore(pull, over)
        arrange(t)
        await settled(t)
        expect(reviews(t)).toBe(1)
      })

      it('waits again from the start when the head commit changes', async () => {
        const t = await reviewed()
        await syncOnce(t)
        at(t, 120_000)
        t.deps.pullRequests.mockResolvedValue([{ ...ready, head: 'f00d' }])
        await syncOnce(t)
        expect(merges(t)).toHaveLength(0)
        at(t, 240_000)
        await syncOnce(t)
        expect(merges(t)).toEqual([['octo/shop', 12, 'rebase', 'f00d']])
      })

      it('waits again from the start after the pull request stops looking ready', async () => {
        const t = await reviewed()
        await syncOnce(t)
        at(t, 60_000)
        t.deps.pullRequests.mockResolvedValue([
          { ...ready, checks: [{ name: 'test', state: 'pending' }] }
        ])
        await syncOnce(t)
        at(t, 120_000)
        t.deps.pullRequests.mockResolvedValue([ready])
        await syncOnce(t)
        expect(merges(t)).toHaveLength(0)
        at(t, 240_000)
        await syncOnce(t)
        expect(merges(t)).toHaveLength(1)
      })

      it('merges a pull request with no checks', async () => {
        const t = await reviewed(autopilot, [{ ...ready, checks: [] }])
        await settled(t)
        expect(merges(t)).toHaveLength(1)
      })

      it("matches the tree of the pull request's own worktree when it isn't the first", async () => {
        const base = tempDir('st-two-')
        const repos = [
          { github: 'octo/api', path: join(base, 'api') },
          { github: 'octo/shop', path: join(base, 'shop') }
        ]
        const worktrees = repos.map((r) => join(`${r.path}-wt.noindex`, '147-dark-mode-toggle'))
        for (const w of worktrees) mkdirSync(w, { recursive: true })
        const t = await reviewed({ ...autopilot, repos }, [ready], { worktrees }, 'other\ntree\n')
        t.deps.pullRequests.mockImplementation(async (repo) =>
          repo === 'octo/shop' ? [ready] : []
        )
        await settled(t, async () => {
          await settle()
          const reads = t.deps.pullRequests.mock.calls.length
          await t.orch.sync('p1')
          await vi.waitFor(() =>
            expect(t.deps.pullRequests.mock.calls.length).toBeGreaterThanOrEqual(reads + 2)
          )
          await settle()
        })
        expect(merges(t)).toHaveLength(1)
      })

      it("logs a failed merge, tells you, and doesn't retry it at the same head", async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const t = await reviewed()
        t.deps.mergePullRequest.mockRejectedValue(new Error('head moved'))
        await settled(t)
        at(t, 600_000)
        await syncOnce(t)
        expect(merges(t)).toHaveLength(1)
        expect(String(error.mock.calls.flat())).toContain('head moved')
        expect(t.deps.notify).toHaveBeenCalledWith(
          'Review: shop#147',
          "Couldn't merge octo/shop#12: head moved",
          expect.anything()
        )
        error.mockRestore()
      })

      it("doesn't tell you about a failed merge while the session is snoozed", async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const t = await reviewed()
        t.deps.mergePullRequest.mockRejectedValue(new Error('head moved'))
        await t.orch.snooze('s1', '2099-01-01T09:00:00.000Z')
        t.emit('s1', 'idle')
        t.deps.notify.mockClear()
        await settled(t)
        expect(merges(t)).toHaveLength(1)
        expect(t.deps.notify).not.toHaveBeenCalled()
        error.mockRestore()
      })

      it("merges when only files git doesn't track differ from the pull request", async () => {
        const t = await reviewed(autopilot, [ready], {}, 'untracked\n')
        t.deps.fingerprint.mockImplementation(async (_script, _trees, tracked) =>
          tracked ? 'tree\n' : 'untracked\n'
        )
        await syncOnce(t)
        await vi.waitFor(() => expect(t.orch.session('s1')!.autoReview?.mergeSeen).toBeDefined())
        at(t, 120_000)
        await syncOnce(t)
        await vi.waitFor(() => expect(merges(t)).toHaveLength(1))
      })

      it("tells you one time when a ready pull request's files stay different from the reviewed ones", async () => {
        const t = await reviewed(autopilot, [{ ...ready, tree: 'other' }])
        slowWorktree(t)
        const told = (): unknown[][] =>
          t.deps.notify.mock.calls.filter(([, body]) => String(body).startsWith("Can't merge"))
        await syncOnce(t)
        expect(told()).toHaveLength(0)
        at(t, 120_000)
        await syncOnce(t)
        at(t, 600_000)
        await syncOnce(t)
        expect(told()).toEqual([
          [
            'Review: shop#147',
            "Can't merge octo/shop#12: the worktree's files differ from the pushed commit",
            expect.anything()
          ]
        ])
      })

      it("doesn't stall a session while it waits for Sandtable's merge", async () => {
        const t = await reviewed(autopilot, [{ ...ready, stage: 'open' }])
        t.deps.pullRequests.mockResolvedValue([ready])
        at(t, 590_000)
        await syncOnce(t)
        at(t, 650_000)
        await syncOnce(t)
        expect(merges(t)).toHaveLength(0)
        expect(t.orch.session('s1')!.stall?.reason).toBeUndefined()
      })

      it("doesn't stall on files that differed after a check is pending again", async () => {
        const other = { ...ready, tree: 'other' }
        const t = await reviewed(autopilot, [other])
        slowWorktree(t)
        await settled(t)
        t.deps.pullRequests.mockResolvedValue([
          { ...other, stage: 'open', checks: [{ name: 'test', state: 'pending' }] }
        ])
        at(t, 600_000)
        await syncOnce(t)
        expect(t.orch.session('s1')!.stall?.reason).toBeUndefined()
      })

      it("doesn't merge after a round whose High finding was sent", async () => {
        const { t } = await gated({}, autopilot)
        t.deps.claude.print.mockResolvedValue(reply('high'))
        t.deps.autoMerge.mockResolvedValue({ method: 'rebase', base: 'main', auto: false })
        t.deps.pullRequests.mockResolvedValue([ready])
        await endTurn(t, 1)
        await vi.waitFor(() => expect(gateOf(t)).toBe('tree\n'))
        await settled(t)
        expect(merges(t)).toHaveLength(0)
      })

      it("doesn't merge when the rounds stopped at the cap", async () => {
        const { t, deny } = await gated({}, autopilot)
        t.deps.claude.print.mockResolvedValue(reply('high'))
        t.deps.autoMerge.mockResolvedValue({ method: 'rebase', base: 'main', auto: false })
        t.deps.pullRequests.mockResolvedValue([ready])
        for (const [round, tree] of ['a\n', 'b\n', 'tree\n'].entries()) {
          t.deps.fingerprint.mockResolvedValue(tree)
          deny()
          await endTurn(t, round + 1)
        }
        await vi.waitFor(() => expect(gateOf(t)).toBe('tree\n'))
        expect((await auto(t))?.stopped).toBe('rounds')
        await settled(t)
        expect(merges(t)).toHaveLength(0)
      })

      it.each<[string, Partial<Project>, PullRequestState, (t: ReturnType<typeof setup>) => void]>([
        ['outside an Autopilot project', {}, ready, () => undefined],
        [
          "when GitHub's auto-merge merges it",
          autopilot,
          ready,
          (t) => t.deps.autoMerge.mockResolvedValue({ method: 'rebase', base: 'main', auto: true })
        ],
        [
          'when the repo check names a problem',
          autopilot,
          ready,
          (t) => t.deps.autoMerge.mockResolvedValue({ problem: 'Needs push access' })
        ],
        ['before GitHub says ready to merge', autopilot, { ...ready, stage: 'open' }, () => {}],
        [
          'with a pending check',
          autopilot,
          { ...ready, checks: [{ name: 'test', state: 'pending' }] },
          () => undefined
        ],
        ['with an unresolved thread', autopilot, { ...ready, threads: pr.threads }, () => {}],
        [
          "when the head commit's files aren't the reviewed ones",
          autopilot,
          { ...ready, tree: 'other' },
          () => undefined
        ],
        ["in another repo than the ticket's", autopilot, { ...ready, repo: 'octo/api' }, () => {}],
        [
          "against another branch than the repo's default",
          autopilot,
          { ...ready, base: 'dev' },
          () => {}
        ],
        [
          'when the files changed after the review',
          autopilot,
          ready,
          (t) => t.deps.fingerprint.mockResolvedValue('tree2\n')
        ]
      ])("doesn't merge %s", async (_, over, state, arrange) => {
        const t = await reviewed(over, [state])
        arrange(t)
        await settled(t)
        expect(merges(t)).toHaveLength(0)
      })
    })

    it('keeps one unchecked finding for the same lines across rounds in an Autopilot project', async () => {
      const { t, deny } = await gated({}, autopilot)
      t.deps.claude.print.mockResolvedValue(reply('medium'))
      deny()
      await endTurn(t, 1)
      t.deps.fingerprint.mockResolvedValue('tree2\n')
      deny()
      await nextBatch(t)
      expect((await t.orch.findings('s1')).findings).toHaveLength(1)
    })

    const leftFrom = async (severity: 'high' | 'medium'): Promise<ReturnType<typeof setup>> => {
      const { t, deny } = await gated({}, autopilot)
      t.deps.claude.print.mockResolvedValue(reply(severity))
      const release = held(t)
      deny()
      t.emit('s1', 'needsYou')
      await vi.waitFor(() => expect(t.deps.claude.print).toHaveBeenCalled())
      await t.orch.setAutoReview('s1', false)
      release()
      await vi.waitFor(() => expect(t.orch.session('s1')?.reviewRounds?.[0].endedAt).toBeDefined())
      await settle()
      expect(await proposalIds(t)).toHaveLength(1)
      await t.orch.setAutoReview('s1', true)
      t.deps.claude.print.mockResolvedValue(reply())
      deny()
      await endTurn(t, 1)
      return t
    }

    it("releases an earlier round's undecided proposal at the next clean round in an Autopilot project", async () => {
      const t = await leftFrom('medium')
      expect(await proposalIds(t)).toEqual([])
      expect((await t.orch.findings('s1')).findings.map((f) => f.checked)).toEqual([false])
      expect((await auto(t))?.stopped).toBe('clean')
      await vi.waitFor(() => expect(gateOf(t)).toBe('tree\n'))
    })

    it("sends an earlier round's undecided High at the next round in an Autopilot project", async () => {
      const t = await leftFrom('high')
      expect(await proposalIds(t)).toEqual([])
      expect((await t.orch.findings('s1')).findings[0].sentAt).toBeDefined()
      expect((await auto(t))?.stopped).toBeUndefined()
    })

    it("sends a High unmet Done when criterion in an Autopilot project, so the round isn't clean", async () => {
      const t = await ready({ autoReview: true, autopilot: true }, [
        ticket({ body: 'Add a toggle.\n\n## Done when\n\n- A works' })
      ])
      await t.orch.sync('p1')
      t.deps.claude.print.mockResolvedValue({
        stdout: JSON.stringify({
          is_error: false,
          structured_output: {
            findings: [],
            unmet: [{ criterion: 'A works', severity: 'high', reason: 'Not done.' }]
          }
        }),
        stderr: '',
        code: 0
      })
      await endTurn(t, 1)
      const [found] = (await t.orch.findings('s1')).findings
      expect([found.title, !!found.proposed, !!found.sentAt]).toEqual(['A works', false, true])
      expect((await auto(t))?.stopped).toBeUndefined()
    })

    it('leaves a removed session alone when the project changes', async () => {
      const { t } = await gated({ removedAt: '2026-11-04T00:00:00.000Z' })
      const p = (await t.orch.listProjects()).find((x) => x.id === 'p1')!
      await t.orch.saveProject({ ...p, autoReview: undefined })
      expect(gateOf(t)).toBeNull()
    })

    it('opens for a session that follows its project when the project turns it off', async () => {
      const { t } = await gated()
      const p = (await t.orch.listProjects()).find((x) => x.id === 'p1')!
      await t.orch.saveProject({ ...p, autoReview: undefined })
      expect(gateOf(t)).toBe('open')
    })
  })
})

describe('pull requests', () => {
  const branch = '147-dark-mode-toggle'
  const pr = (over: Partial<PullRequestState> = {}): PullRequestState => ({
    repo: 'octo/shop',
    number: 12,
    title: 'Dark mode',
    url: 'https://github.com/octo/shop/pull/12',
    reviewDecision: null,
    stage: 'checksFailing',
    mergeable: 'MERGEABLE',
    base: 'main',
    head: 'c0ffee',
    tree: 'tree',
    checks: [
      { name: 'test', state: 'failing', jobId: 501 },
      { name: 'lint', state: 'passing', jobId: 502 },
      { name: 'build', state: 'failing', jobId: 503, url: 'https://ci.example/\u202e503' }
    ],
    threads: [
      {
        id: 'T_1',
        path: 'src/a.ts',
        line: 3,
        startLine: 2,
        anchor: 'let i = 0',
        author: 'rev',
        body: 'Off by one.',
        url: 'u1'
      },
      {
        id: 'T_2',
        path: '../../etc/x',
        line: null,
        startLine: null,
        anchor: null,
        author: 'rev',
        body: 'Hm',
        url: 'u2'
      },
      {
        id: 'T_3',
        path: 'src/gone.ts',
        line: 1,
        startLine: null,
        anchor: null,
        author: 'rev',
        body: 'Gone',
        url: 'u3'
      }
    ],
    ...over
  })
  const ready = async (): Promise<ReturnType<typeof setup> & { main: string }> => {
    const base = tempDir('st-prs-')
    const main = join(base, 'shop-wt.noindex', branch)
    const front = join(base, 'shop-web-wt.noindex', branch)
    mkdirSync(join(main, 'src'), { recursive: true })
    writeFileSync(join(main, 'src/a.ts'), 'import x\nlocal edit\ni++\n')
    const t = setup({
      projects: [
        {
          ...project,
          repos: [
            { github: 'octo/shop', path: join(base, 'shop') },
            { github: 'octo/shop-web', path: join(base, 'shop-web') }
          ]
        }
      ],
      sessions: [session({ state: 'needsYou', worktrees: [main, front] })]
    })
    t.deps.pullRequests.mockImplementation(async (repo) => (repo === 'octo/shop' ? [pr()] : []))
    await t.orch.reconnect()
    return { ...t, main }
  }

  it("reads each worktree repo's open pull requests for the session branch", async () => {
    const t = await ready()
    expect(await t.orch.pullRequests('s1')).toEqual([pr()])
    expect(t.deps.pullRequests.mock.calls).toEqual([
      ['octo/shop', branch],
      ['octo/shop-web', branch]
    ])
  })

  it('returns the repos that answered and throws only when none did', async () => {
    const t = await ready()
    t.deps.pullRequests.mockImplementation(async (repo) => {
      if (repo === 'octo/shop-web') throw new Error('rate limited')
      return [pr()]
    })
    expect(await t.orch.pullRequests('s1')).toEqual([pr()])
    t.deps.pullRequests.mockRejectedValue(new Error('rate limited'))
    await expect(t.orch.pullRequests('s1')).rejects.toThrow('rate limited')
  })

  it('adds a failing check with its failed log, once', async () => {
    const t = await ready()
    const changes: string[] = []
    t.orch.onChange((id) => changes.push(id))
    t.deps.failedLog.mockResolvedValueOnce('Error\u200b: expected 1')
    const added = await t.orch.addCheck('s1', 'octo/shop', 501, 'test')
    expect(added).toEqual({
      id: expect.any(String),
      sessionId: 's1',
      source: 'check',
      ref: '501',
      title: 'test',
      text: 'This check failed. Fix what its failed log shows.',
      log: 'Error: expected 1',
      checked: true
    })
    expect(t.deps.failedLog).toHaveBeenCalledWith('octo/shop', 501)
    expect(changes).toEqual(['p1'])
    expect(await t.orch.addCheck('s1', 'octo/shop', 501, 'test')).toEqual(added)
    expect((await t.orch.findings('s1')).findings).toHaveLength(1)
    await t.orch.flush()
    expect(t.saved().findings).toEqual([added])
  })

  it('replaces a check added without its log when you add it again', async () => {
    const t = await ready()
    t.deps.failedLog.mockRejectedValueOnce(new Error('rate limited'))
    const first = await t.orch.addCheck('s1', 'octo/shop', 501, 'test')
    expect(first).not.toHaveProperty('log')
    const second = await t.orch.addCheck('s1', 'octo/shop', 501, 'test')
    expect(second.log).toBe('Error: expected 1')
    expect((await t.orch.findings('s1')).findings).toEqual([second])
  })

  it('stores nothing when the project goes while a check or thread is read', async () => {
    const t = await ready()
    t.deps.failedLog.mockImplementationOnce(async () => {
      await t.orch.removeProject('p1')
      return 'log'
    })
    await expect(t.orch.addCheck('s1', 'octo/shop', 501, 'test')).rejects.toThrow('Unknown project')
    await t.orch.flush()
    expect(t.saved().findings).toEqual([])
  })

  it('stores nothing when the worktree is removed while a thread is read', async () => {
    const t = await ready()
    t.deps.pullRequests.mockImplementationOnce(async () => {
      t.orch.session('s1')!.removedAt = '2026-10-24T12:00:00.000Z'
      return [pr()]
    })
    await expect(t.orch.addThread('s1', 'octo/shop', 'T_1')).rejects.toThrow(
      'The worktree was removed'
    )
    expect((await t.orch.findings('s1')).findings).toEqual([])
  })

  it("adds a check whose log Sandtable can't read, saying why and where to look", async () => {
    const t = await ready()
    t.deps.failedLog.mockRejectedValue(
      new Error("Couldn't read the failed log: log\u202e not found\u200b")
    )
    expect(await t.orch.addCheck('s1', 'octo/shop', 503, 'build')).toEqual({
      id: expect.any(String),
      sessionId: 's1',
      source: 'check',
      ref: '503',
      title: 'build',
      text: "This check failed. Sandtable couldn't read its log: Couldn't read the failed log: log not found. Details: https://ci.example/503",
      checked: true
    })
    expect((await t.orch.addCheck('s1', 'octo/shop', 501, 'test')).text).toContain(
      'Details: https://github.com/octo/shop/pull/12'
    )
  })

  it('refuses a check the pull request does not have failing', async () => {
    const t = await ready()
    for (const [repo, job, name] of [
      ['octo/shop', 502, 'lint'],
      ['octo/shop', 999, 'test'],
      ['octo/shop', 501, 'lint'],
      ['octo/shop-web', 501, 'test']
    ] as const)
      await expect(t.orch.addCheck('s1', repo, job, name)).rejects.toThrow(
        'Not a failing check of this pull request'
      )
    expect(t.deps.failedLog).not.toHaveBeenCalled()
  })

  it("adds a thread in its repo's worktree with its start line's text from GitHub, once", async () => {
    const t = await ready()
    const added = await t.orch.addThread('s1', 'octo/shop', 'T_1')
    expect(added).toEqual({
      id: expect.any(String),
      sessionId: 's1',
      source: 'thread',
      ref: 'T_1',
      title: 'rev on src/a.ts',
      author: 'rev',
      text: 'Off by one.',
      worktree: t.main,
      path: 'src/a.ts',
      start: 2,
      end: 3,
      anchor: 'let i = 0',
      checked: true
    })
    expect(await t.orch.addThread('s1', 'octo/shop', 'T_1')).toEqual(added)
    expect(await t.orch.addThread('s1', 'octo/shop', 'T_2')).toEqual({
      id: expect.any(String),
      sessionId: 's1',
      source: 'thread',
      ref: 'T_2',
      title: 'rev',
      author: 'rev',
      text: 'Hm',
      worktree: t.main,
      checked: true
    })
    expect(await t.orch.addThread('s1', 'octo/shop', 'T_3')).not.toHaveProperty('anchor')
    await expect(t.orch.addThread('s1', 'octo/shop', 'T_9')).rejects.toThrow(
      'Not an open thread of this pull request'
    )
  })
})
