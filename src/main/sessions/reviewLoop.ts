import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type {
  AutoReview,
  Finding,
  Project,
  PullRequestState,
  RepoChanges,
  ReviewRound,
  SessionRecord,
  SessionState,
  Stall,
  Ticket
} from '../../shared/types'
import { AUTO_CHECK_SENDS, AUTO_REVIEW_ROUNDS } from '../../shared/types'
import { anchorLine, findingsMessage } from '../../shared/findings'
import {
  STALL_MS,
  autoReviewOn,
  continueOn,
  sessionRepo,
  sessionRepos
} from '../../shared/sessions'
import { sameRepo, type Service } from '../../shared/repo'
import { sessionDraft } from '../../shared/drafts'
import type { Orchestrator, OrchestratorDeps } from '../orchestrator'
import type { MergeMethod } from '../github/autoMerge'
import type { PrintRun } from './chat'
import { oneLine, openingPrompt, redact, withoutUnsafe } from './claudeLaunch'
import { diffText, MAX_ISSUE_BYTES, parseReview, reviewArgs, reviewPrompt } from './review'
import { typeIntoTmux } from './tmux'
import { promptTyped } from './prompt'
import { messageOf } from '../../shared/errors'
import { eventsSize, hasEvent } from './hookEvents'

const MAX_ANCHOR_FILE_BYTES = 5_000_000

/** Why a held pull request can't be released when the worktrees' files can't be fingerprinted. */
export const GATE_UNCHECKED =
  "Sandtable couldn't check the worktree's files, so it can't open the pull request gate. Turn off Automatic review for this session to let Claude open it."

/** What Sandtable types to continue a session after its plan limit resets. */
export const LIMIT_CONTINUE = 'Your plan limit has reset. Continue where you stopped.'

const LIMIT_WAIT_MS = 120_000
const MERGE_WAIT_MS = 120_000
const RECHECK_TRIES = 3

/** What an Autopilot project's sync types to ask Claude to open the pull request after the gate opens. */
export const PR_ASK =
  'The automatic review passed, so the pull request gate is open. Open the pull request.'

/** What an Autopilot project's sync types to ask Claude to push after a push waited for a clean round. */
export const PUSH_ASK = 'The automatic review passed. Push your changes now.'

const sameLines = (a: Finding, b: Finding): boolean =>
  a.worktree === b.worktree &&
  a.path === b.path &&
  a.start === b.start &&
  a.end === b.end &&
  a.title === b.title

type PrsOf = { worktree: string; prs: PullRequestState[] }[]

type ReviewLoop = Pick<
  Orchestrator,
  | 'findings'
  | 'addFinding'
  | 'updateFinding'
  | 'removeFinding'
  | 'sendFindings'
  | 'review'
  | 'pullRequests'
  | 'addCheck'
  | 'addThread'
  | 'setAutoReview'
  | 'setContinueAfterLimit'
> & {
  autoRound(s: SessionRecord, recheckedHead?: string): Promise<void>
  retryRound(s: SessionRecord): Promise<void>
  autoPrFindings(s: SessionRecord): Promise<void>
  autoOn(s: SessionRecord): boolean
  inRound(sessionId: string): boolean
  leaveRound(sessionId: string): void
  pending(sessionId: string): boolean
  untouched(s: SessionRecord): Promise<boolean>
  syncGate(s: SessionRecord): Promise<void>
  continueAfterLimit(s: SessionRecord): Promise<void>
  stallOf(
    s: SessionRecord,
    asking: boolean,
    syncError: string | null
  ): Promise<Required<Omit<Stall, 'since'>> | null>
}

/** Builds the review loop over the orchestrator's sessions and stored findings. */
export function createReviewLoop(ctx: {
  deps: Pick<
    OrchestratorDeps,
    'tmux' | 'pullRequests' | 'failedLog' | 'draft' | 'autoMerge' | 'mergePullRequest'
  >
  now: () => Date
  findings: () => Finding[]
  setFindings: (next: Finding[]) => void
  persist: () => Promise<void>
  changed: (projectId: string) => void
  sessionById: (id: string) => SessionRecord
  projectById: (id: string) => Project
  assertCurrent: (s: SessionRecord) => void
  assertSendable: (s: SessionRecord) => Promise<void>
  sending: Set<string>
  changesOf: (sessionId: string) => Promise<RepoChanges[]>
  labelOf: (ticketKey: string) => string
  printRun: PrintRun
  ticketOf: (s: SessionRecord) => Ticket | undefined
  serviceOf: (s: SessionRecord) => Service
  notifyWaiting: (s: SessionRecord, ticketKey: string, body: string) => void
  entryCount: (sessionId: string) => Promise<number>
  roundStarted: (s: SessionRecord, ticketKey: string) => boolean
  roundEnded: (s: SessionRecord, quiet: boolean) => void
  fingerprint: (s: SessionRecord, tracked?: boolean) => Promise<string>
  gateFile: (id: string) => string
}): ReviewLoop {
  const { deps, now, persist, changed, sessionById, projectById, assertCurrent } = ctx
  const { assertSendable, changesOf, labelOf, printRun, sending } = ctx
  const reviewing = new Set<string>()
  const reviewErrors = new Map<string, string>()
  const autoRunning = new Set<string>()
  const KEPT_ROUNDS = 20
  const inRound = new Set<string>()
  const autoOn = (s: SessionRecord): boolean => {
    try {
      return autoReviewOn(projectById(s.projectId), s)
    } catch {
      return false
    }
  }
  const autoOf = (s: SessionRecord): AutoReview => (s.autoReview ??= { rounds: 0 })
  const drafted = async (s: SessionRecord): Promise<boolean> =>
    !!(await deps.draft(sessionDraft(s.id)))
  const untouched = async (s: SessionRecord): Promise<boolean> =>
    !(await drafted(s)) &&
    (await deps.tmux.captureTmux(s.tmuxName, true).then(
      (pane) => !promptTyped(pane),
      () => false
    ))
  const quiet = async (s: SessionRecord, state: SessionState = 'needsYou'): Promise<boolean> =>
    (await untouched(s)) && s.state === state && !s.capped

  const waitingFor = (s: SessionRecord): number =>
    ctx
      .findings()
      .filter(
        (f) =>
          f.sessionId === s.id &&
          (f.proposed || (f.source === 'review' && f.severity === 'high' && !f.sentAt))
      ).length
  const gates = new Map<string, Promise<void>>()
  const scanned = new Map<string, number>()
  const gateFrom = (s: SessionRecord): number =>
    Math.max(s.autoReview?.gateFrom ?? 0, scanned.get(s.id) ?? 0)
  const reviewedGates = new Set<string>()
  const gateText = async (s: SessionRecord): Promise<string | null> => {
    if (!autoOn(s)) return 'open'
    const reviewed = s.autoReview?.fingerprint
    if (!reviewed || waitingFor(s)) return null
    if (s.reviewRounds?.at(-1)?.error && s.autoReview?.stopped !== 'clean') return null
    const now = await ctx.fingerprint(s).catch(() => null)
    return now === reviewed && autoOn(s) ? now : null
  }
  const writeGate = async (s: SessionRecord): Promise<void> => {
    const text = await gateText(s)
    const file = ctx.gateFile(s.id)
    if (text === null) await rm(file, { force: true })
    else {
      const temp = `${file}.${randomUUID()}`
      await mkdir(dirname(file), { recursive: true })
      await writeFile(temp, text)
      await rename(temp, file)
    }
    if (text === null || text === 'open') reviewedGates.delete(s.id)
    else if (s.autoReview?.held) reviewedGates.add(s.id)
    if (text !== null && s.autoReview?.held) {
      delete s.autoReview.held
      await persist()
      changed(s.projectId)
    }
  }
  const syncGate = (s: SessionRecord): Promise<void> => {
    if (!s.ticketKey || !s.worktrees.length || s.removedAt) return Promise.resolve()
    const next = (gates.get(s.id) ?? Promise.resolve()).then(() => writeGate(s))
    const settled = next.catch(() => undefined)
    gates.set(s.id, settled)
    return settled
  }

  const findingById = (sessionId: string, id: string): Finding => {
    const f = ctx.findings().find((x) => x.sessionId === sessionId && x.id === id)
    if (!f) throw new Error('Unknown finding')
    return f
  }
  const anchoredToFile = async (f: Finding): Promise<Finding> => {
    if (!f.worktree || !f.path || f.start === undefined || f.anchor === undefined) return f
    const file = join(f.worktree, f.path)
    const info = await lstat(file).catch(() => null)
    const text =
      info?.isFile() && info.size <= MAX_ANCHOR_FILE_BYTES
        ? await readFile(file, 'utf8').catch(() => null)
        : null
    const lines = text?.split(/\r?\n/).map((t, i) => ({ new: i + 1, text: t })) ?? []
    const moved = anchorLine(lines, { start: f.start, end: f.end ?? f.start, anchor: f.anchor })
    return moved ? { ...f, ...moved } : f
  }

  const pullRequestsOf = async (s: SessionRecord): Promise<PrsOf> => {
    const { repos } = projectById(s.projectId)
    const read = await Promise.allSettled(
      s.worktrees.flatMap((worktree) =>
        sessionRepos(repos, { ...s, worktrees: [worktree] }).map(async (r) => ({
          worktree,
          prs: s.branch ? await deps.pullRequests(r.github, s.branch) : []
        }))
      )
    )
    const failed = read.find((r) => r.status === 'rejected')
    if (failed && read.every((r) => r.status === 'rejected')) throw failed.reason
    return read.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
  }
  const addPrFinding = async (
    s: SessionRecord,
    source: 'check' | 'thread' | 'conflict',
    ref: string,
    checked: boolean,
    read: () => Promise<Omit<Finding, 'id' | 'sessionId' | 'source' | 'ref' | 'checked'>>
  ): Promise<Finding> => {
    const same = (f: Finding): boolean =>
      f.sessionId === s.id && f.source === source && f.ref === ref
    const known = (): Finding | undefined =>
      ctx.findings().find((f) => same(f) && (!checked || source !== 'check' || f.log !== undefined))
    const before = known()
    if (before) return before
    const fields = await read()
    assertCurrent(s)
    if (!checked && !autoOn(s)) throw new Error('Automatic review is off')
    const during = known()
    if (during) return during
    const added: Finding = {
      id: randomUUID(),
      sessionId: s.id,
      source,
      ref,
      ...fields,
      checked
    }
    ctx.setFindings([...ctx.findings().filter((f) => !same(f)), added])
    await persist()
    changed(s.projectId)
    return added
  }

  const reviewOf = async (s: SessionRecord, keepUndecided = false): Promise<Finding[]> => {
    const { ticketKey } = s
    if (!ticketKey) throw new Error('Only a ticket session has a review')
    if (reviewing.has(s.id)) throw new Error('A review is already running')
    projectById(s.projectId)
    reviewing.add(s.id)
    reviewErrors.delete(s.id)
    changed(s.projectId)
    try {
      const changes = await changesOf(s.id)
      const diff = diffText(changes)
      if (!diff) throw new Error(changes.find((c) => c.error)?.error ?? 'No changes to review')
      const ticket = ctx.ticketOf(s)
      const issue = ticket && openingPrompt(ticket, ctx.serviceOf(s), s.note, MAX_ISSUE_BYTES)
      const stdout = await printRun(
        s.projectId,
        ticketKey,
        'Review',
        s.worktrees[0],
        (id) => reviewArgs(reviewPrompt(diff, issue), id, labelOf(ticketKey), s.worktrees.slice(1)),
        600_000
      )
      assertCurrent(s)
      const parsed = parseReview(stdout, changes, issue)
      const count = (s.reviews?.count ?? 0) + 1
      s.reviews = { count, at: now().toISOString() }
      const proposals: Finding[] = parsed.map((p) => ({
        id: randomUUID(),
        sessionId: s.id,
        source: 'review',
        ...p,
        review: count,
        proposed: true,
        checked: true
      }))
      ctx.setFindings([
        ...ctx
          .findings()
          .filter(
            (f) =>
              f.sessionId !== s.id ||
              !f.proposed ||
              (keepUndecided && !proposals.some((p) => sameLines(p, f)))
          ),
        ...proposals
      ])
      await persist()
      return proposals
    } catch (err) {
      reviewErrors.set(s.id, messageOf(err))
      throw err
    } finally {
      reviewing.delete(s.id)
      changed(s.projectId)
    }
  }

  const sendTo = async (s: SessionRecord, ids: string[], automated = false): Promise<Finding[]> => {
    await assertSendable(s)
    if (sending.has(s.id)) throw new Error('Already sending')
    const chosen = ctx
      .findings()
      .filter((f) => f.sessionId === s.id && ids.includes(f.id) && !f.proposed && !f.sentAt)
    if (!chosen.length) return []
    sending.add(s.id)
    try {
      const anchored = await Promise.all(chosen.map(anchoredToFile))
      await assertSendable(s)
      if (automated && !(autoOn(s) && (await quiet(s)))) return []
      await typeIntoTmux(
        deps.tmux,
        s.tmuxName,
        withoutUnsafe(findingsMessage(anchored, s.worktrees.length > 1, automated)),
        () => {
          const sentAt = now().toISOString()
          for (const f of chosen) f.sentAt = sentAt
        }
      )
    } finally {
      sending.delete(s.id)
      if (chosen.some((f) => f.sentAt)) {
        await persist()
        changed(s.projectId)
        await syncGate(s)
      }
    }
    return chosen.filter((f) => f.sentAt)
  }

  const checkTo = async (
    s: SessionRecord,
    repo: string,
    jobId: number,
    name: string,
    checked = true,
    read?: PrsOf
  ): Promise<Finding> =>
    addPrFinding(s, 'check', String(jobId), checked, async () => {
      const found = (read ?? (await pullRequestsOf(s)))
        .flatMap((w) => w.prs)
        .filter((p) => p.repo === repo)
        .flatMap((p) => p.checks.map((check) => ({ check, pr: p })))
        .find(({ check: c }) => c.jobId === jobId && c.name === name && c.state === 'failing')
      if (!found) throw new Error('Not a failing check of this pull request')
      const { check, pr } = found
      try {
        return {
          title: check.name,
          text: 'This check failed. Fix what its failed log shows.',
          log: withoutUnsafe(await deps.failedLog(repo, jobId))
        }
      } catch (err) {
        const why = withoutUnsafe(messageOf(err))
        return {
          title: check.name,
          text: `This check failed. Sandtable couldn't read its log: ${why}. Details: ${withoutUnsafe(check.url ?? pr.url)}`
        }
      }
    })

  const threadTo = async (
    s: SessionRecord,
    repo: string,
    threadId: string,
    checked = true,
    read?: PrsOf
  ): Promise<Finding> =>
    addPrFinding(s, 'thread', threadId, checked, async () => {
      const found = (read ?? (await pullRequestsOf(s))).flatMap(({ worktree, prs }) =>
        prs
          .filter((p) => p.repo === repo)
          .flatMap((p) => p.threads.filter((t) => t.id === threadId).map((t) => ({ worktree, t })))
      )[0]
      if (!found) throw new Error('Not an open thread of this pull request')
      const { worktree, t } = found
      const inside = resolve(worktree, t.path).startsWith(`${worktree}/`)
      const start = t.startLine ?? t.line
      const anchor = inside && start !== null ? (t.anchor ?? undefined) : undefined
      return {
        title: inside ? `${t.author} on ${t.path}` : t.author,
        author: t.author,
        text: t.body.trim() || t.url,
        worktree,
        ...(inside && { path: t.path }),
        ...(inside && start !== null && t.line !== null && { start, end: t.line }),
        ...(anchor !== undefined && { anchor })
      }
    })

  const askForPr = async (s: SessionRecord): Promise<void> => {
    if (s.autoReview?.prAsked || s.autoReview?.stopped === 'rounds' || s.mergedAt) return
    const gate = await gateText(s)
    if (gate === null || gate === 'open') return
    await typeWhenQuiet(
      s,
      PR_ASK,
      () => {
        autoOf(s).prAsked = true
        delete autoOf(s).pushWanted
      },
      'needsYou',
      () => !!s.autoReview?.prAsked || !autoOn(s)
    )
  }

  const askToPush = async (s: SessionRecord): Promise<void> => {
    const want = s.autoReview?.pushWanted
    if (!want || (await gateText(s)) !== want) return
    await typeWhenQuiet(
      s,
      PUSH_ASK,
      () => delete autoOf(s).pushWanted,
      'needsYou',
      () => s.autoReview?.pushWanted !== want || !autoOn(s)
    )
  }

  const typeWhenQuiet = async (
    s: SessionRecord,
    text: string,
    typed: () => void,
    state: SessionState,
    done: () => boolean
  ): Promise<void> => {
    await assertSendable(s)
    if (done() || sending.has(s.id) || autoRunning.has(s.id)) return
    sending.add(s.id)
    try {
      if (!(await quiet(s, state)) || done()) return
      await typeIntoTmux(deps.tmux, s.tmuxName, text, typed)
    } finally {
      sending.delete(s.id)
      if (done()) {
        await persist()
        changed(s.projectId)
      }
    }
  }

  const pushedAs = (
    prs: { pr: PullRequestState; line: number }[],
    trees: string
  ): PullRequestState | undefined =>
    prs.find(({ pr, line }) => trees.split('\n')[line] === pr.tree)?.pr
  const mergeable = async (
    s: SessionRecord,
    read: PrsOf
  ): Promise<{ repo: string; pr: PullRequestState; method: MergeMethod } | undefined> => {
    if (!s.ticketKey || s.autoReview?.stopped !== 'clean') return
    const repo = sessionRepo(projectById(s.projectId).repos, s)
    const ready = read.flatMap(({ worktree, prs }) =>
      prs
        .filter(
          (pr) =>
            sameRepo(pr.repo, repo) &&
            pr.stage === 'readyToMerge' &&
            !pr.threads.length &&
            pr.checks.every((c) => c.state === 'passing') &&
            pr.head &&
            s.autoReview?.mergeTried !== pr.head
        )
        .map((pr) => ({ pr, line: s.worktrees.indexOf(worktree) }))
    )
    if (!ready.length) return void unmatched.delete(s.id)
    const gate = await gateText(s)
    if (gate === 'open') return
    if (gate === null && (unread.has(s.id) || waitingFor(s))) return
    const told = unmatched.get(s.id)
    if (gate === null && told?.told && ready.some(({ pr }) => pr.head === told.head)) return
    const found = await deps.autoMerge(repo)
    if (!('method' in found) || found.auto) return
    if (gate === null) {
      const files = await ctx.fingerprint(s).catch(() => '')
      if (files && !pushedAs(ready, files)) tellUnmatched(s, repo, ready[0].pr)
      return
    }
    const pr =
      pushedAs(ready, gate) ?? pushedAs(ready, await ctx.fingerprint(s, true).catch(() => ''))
    if (!pr) return tellUnmatched(s, repo, ready[0].pr)
    unmatched.delete(s.id)
    if (pr.base === found.base) return { repo, pr, method: found.method }
    return undefined
  }
  const unmatched = new Map<string, { head: string; at: number; told?: true }>()
  const tellUnmatched = (s: SessionRecord, repo: string, pr: PullRequestState): undefined => {
    if (s.state !== 'needsYou') return void unmatched.delete(s.id)
    const at = now().getTime()
    const seen = unmatched.get(s.id)
    if (seen?.head !== pr.head) return void unmatched.set(s.id, { head: pr.head, at })
    if (seen.told || at - seen.at < MERGE_WAIT_MS) return
    seen.told = true
    ctx.notifyWaiting(
      s,
      s.ticketKey!,
      `Can't merge ${repo}#${pr.number}: the worktree's files differ from the pushed commit`
    )
  }
  const unread = new Map<string, number>()
  const recheck = async (s: SessionRecord, read: PrsOf): Promise<void> => {
    const auto = s.autoReview
    const failed = !!s.reviewRounds?.at(-1)?.error
    if (s.state !== 'needsYou' || !auto?.fingerprint || auto.stopped !== 'clean') return
    const repo = sessionRepo(projectById(s.projectId).repos, s)
    const open = read.flatMap(({ worktree, prs }) =>
      prs
        .filter(
          (pr) => sameRepo(pr.repo, repo) && pr.head && (failed || pr.head !== auto.rechecked?.head)
        )
        .map((pr) => ({ pr, line: s.worktrees.indexOf(worktree) }))
    )
    if (!open.length || pushedAs(open, auto.fingerprint)) return
    const files = await ctx.fingerprint(s).catch(() => '')
    if (!files || files === auto.fingerprint) return
    const pr =
      pushedAs(open, files) ?? pushedAs(open, await ctx.fingerprint(s, true).catch(() => ''))
    if (!pr) return
    const found = await deps.autoMerge(repo)
    if (!('method' in found) || found.auto || pr.base !== found.base) return
    const tries = auto.rechecked?.head === pr.head ? auto.rechecked.tries : 0
    unread.set(s.id, tries)
    if (tries >= RECHECK_TRIES) return
    void loop.autoRound(s, pr.head)
  }
  const mergeWhenReady = async (s: SessionRecord, read: PrsOf): Promise<void> => {
    const next = await mergeable(s, read)
    if (!next) {
      if (!s.autoReview?.mergeSeen) return
      delete s.autoReview.mergeSeen
      return persist()
    }
    const { repo, pr, method } = next
    const auto = autoOf(s)
    const at = now().getTime()
    if (auto.mergeSeen?.head !== pr.head) {
      auto.mergeSeen = { head: pr.head, at }
      return persist()
    }
    if (at - auto.mergeSeen.at < MERGE_WAIT_MS) return
    delete auto.mergeSeen
    auto.mergeTried = pr.head
    await persist()
    await deps.mergePullRequest(repo, pr.number, method, pr.head).catch((err) => {
      console.error(`Sandtable could not merge ${repo}#${pr.number}`, err)
      ctx.notifyWaiting(
        s,
        s.ticketKey!,
        `Couldn't merge ${repo}#${pr.number}: ${redact(oneLine(messageOf(err)))}`
      )
    })
  }

  const addingPr = new Set<string>()
  const again = new Set<string>()
  const lastRead = new Map<string, PrsOf>()
  const addPrFindings = async (s: SessionRecord): Promise<void> => {
    const read = await pullRequestsOf(s)
    lastRead.set(s.id, read)
    unread.delete(s.id)
    const prs = read.flatMap((w) => w.prs)
    const add = async (ref: string, read: () => Promise<Finding>): Promise<void> => {
      if (!autoOn(s) || s.autoReview?.added?.includes(ref)) return
      await read()
      const auto = autoOf(s)
      auto.added = [...(auto.added ?? []), ref]
      await persist()
    }
    const unsent = (source: Finding['source'], refs: (ref: string) => boolean): Finding[] =>
      ctx
        .findings()
        .filter(
          (f) => f.sessionId === s.id && f.source === source && !f.sentAt && refs(f.ref ?? '')
        )
    const conflicts: string[] = []
    const checks: string[] = []
    for (const pr of prs) {
      const key = `conflict:${pr.repo}#${pr.number}:`
      const known = s.autoReview?.added ?? []
      if (pr.mergeable === 'MERGEABLE') {
        if (known.some((r) => r.startsWith(key))) {
          autoOf(s).added = known.filter((r) => !r.startsWith(key))
          await persist()
        }
      } else if (pr.stage === 'conflicts') {
        const open = (): Finding[] => unsent('conflict', (ref) => `conflict:${ref}`.startsWith(key))
        if (!known.some((r) => r.startsWith(key))) {
          const ref = open()[0]?.ref ?? `${pr.repo}#${pr.number}:${randomUUID()}`
          await add(`conflict:${ref}`, () =>
            addPrFinding(s, 'conflict', ref, false, async () => ({
              title: `${pr.repo}#${pr.number}`,
              text: 'This pull request conflicts with its base branch. Merge or rebase on the base branch, resolve the conflicts, and push.'
            }))
          ).catch(() => undefined)
        }
        conflicts.push(...open().map((f) => f.id))
      }
      for (const c of pr.checks)
        if (c.state === 'failing' && c.jobId !== undefined) {
          const jobId = c.jobId
          await add(`check:${jobId}`, () => checkTo(s, pr.repo, jobId, c.name, false, read)).catch(
            () => undefined
          )
          checks.push(
            ...unsent('check', (ref) => ref === String(jobId))
              .filter((f) => f.log)
              .map((f) => f.id)
          )
        }
      for (const t of pr.threads)
        await add(`thread:${t.id}`, () => threadTo(s, pr.repo, t.id, false, read)).catch(
          () => undefined
        )
    }
    if (!projectById(s.projectId).autopilot || autoRunning.has(s.id)) return
    if (s.autoReview?.stopped === 'rounds') return
    if (!prs.length) return askForPr(s)
    autoOf(s).prAsked = true
    const capped = (s.autoReview?.checkSends ?? 0) >= AUTO_CHECK_SENDS
    const ids = [...conflicts, ...(capped ? [] : checks)]
    if (!ids.length) {
      await askToPush(s)
      await recheck(s, read)
      return mergeWhenReady(s, read)
    }
    const sent = await sendTo(s, ids, true).catch(() => [])
    if (sent.some((f) => checks.includes(f.id))) {
      const auto = autoOf(s)
      auto.checkSends = (auto.checkSends ?? 0) + 1
      await persist()
    }
  }

  const loop: ReviewLoop = {
    autoOn,
    inRound: (sessionId) => inRound.has(sessionId),
    leaveRound: (sessionId) => void inRound.delete(sessionId),
    pending: (sessionId) => autoRunning.has(sessionId),
    untouched,
    syncGate,

    async continueAfterLimit(s) {
      const at = s.stop?.resetsAt
      if (s.state !== 'limitReached' || at === undefined) return
      if (s.continuedFor === at || at + LIMIT_WAIT_MS > now().getTime()) return
      const wanted = (): boolean => {
        const project = projectById(s.projectId)
        return (!!project.autopilot && !!s.ticketKey) || continueOn(project, s)
      }
      if (!wanted()) return
      await typeWhenQuiet(
        s,
        LIMIT_CONTINUE,
        () => (s.continuedFor = at),
        'limitReached',
        () => s.continuedFor === at || !wanted()
      )
    },

    async stallOf(s, asking, syncError) {
      if (asking) return { reason: 'Claude asks you something', next: 'Answer in the session.' }
      if (s.capped)
        return { reason: 'The session reached its token cap', next: 'Raise the cap to continue.' }
      if (syncError)
        return {
          reason: `Sandtable can't sync: ${redact(oneLine(syncError))}`,
          next: 'Autopilot does nothing until a sync works.'
        }
      const read = autoOn(s) ? lastRead.get(s.id) : undefined
      const prs = (read ?? (await pullRequestsOf(s).catch(() => []))).flatMap((w) => w.prs)
      if (s.autoReview?.mergeSeen || prs.some((pr) => pr.checks.some((c) => c.state === 'pending')))
        return null
      if (autoOn(s) && s.autoReview?.stopped === 'rounds')
        return {
          reason: `The review stopped after ${AUTO_REVIEW_ROUNDS} rounds`,
          next: "Claude can't push or open the pull request. Turn Automatic review off and on, then send Claude a message."
        }
      const declined = autoOn(s) && s.autoReview?.declined
      if (declined && declined === (await ctx.fingerprint(s).catch(() => undefined)))
        return {
          reason: "Claude didn't change the code after the review's High finding",
          next: 'If you accept the code, tell Claude to go ahead. Or record your decision in the ticket, and turn Automatic review off and on to review it again.'
        }
      if ((unread.get(s.id) ?? 0) >= RECHECK_TRIES)
        return {
          reason: `The review of the pull request's changes failed ${RECHECK_TRIES} times`,
          next: 'Turn Automatic review off and on, then send Claude a message.'
        }
      if (unread.has(s.id))
        return {
          reason: "The pull request has changes that the review hasn't read",
          next: 'Send or clear any message in the composer. Autopilot tries the review again at each sync.'
        }
      if (unmatched.get(s.id)?.told)
        return {
          reason: "The worktree's files differ from the pushed commit",
          next: "The pull request can't merge. Commit or remove the extra files."
        }
      return {
        reason: `No activity for ${STALL_MS / 60_000} minutes`,
        next: 'Open the session to see where it stands.'
      }
    },

    async retryRound(s) {
      if (s.state !== 'needsYou' || !autoOn(s) || autoRunning.has(s.id)) return
      if (!projectById(s.projectId).autopilot) return
      if (await hasEvent(s.eventsFile, 'SandtableGate', gateFrom(s))) await loop.autoRound(s)
    },

    async autoRound(s, recheckedHead) {
      const { ticketKey } = s
      if (!autoOn(s) || !ticketKey || autoRunning.has(s.id)) return
      if (s.state !== 'needsYou' || s.capped || reviewing.has(s.id)) return
      autoRunning.add(s.id)
      let round: ReviewRound | undefined
      const endReview = (): void => {
        inRound.delete(s.id)
        if (s.state !== 'reviewing') return
        s.state = 'needsYou'
        s.stall = { since: now().toISOString() }
      }
      try {
        await assertSendable(s)
        if (await drafted(s)) return
        const size = await eventsSize(s.eventsFile)
        const from = gateFrom(s)
        const gated = await hasEvent(s.eventsFile, 'SandtableGate', from)
        const pushed = gated && (await hasEvent(s.eventsFile, 'SandtablePushGate', from))
        if (!gated) scanned.set(s.id, size)
        if (gated && !s.autoReview?.held) {
          autoOf(s).held = true
          await persist()
          changed(s.projectId)
        }
        const stopped = s.autoReview?.stopped
        if (stopped === 'rounds' && gated) {
          autoOf(s).gateFrom = size
          await persist()
          ctx.notifyWaiting(
            s,
            ticketKey,
            `${pushed ? 'The push' : 'The pull request'} waits for you: the review stopped after ${AUTO_REVIEW_ROUNDS} rounds`
          )
        }
        if (stopped === 'rounds' || (stopped === 'clean' && !gated && !recheckedHead)) return
        const due = gated || !!recheckedHead || (!!s.autoReview?.rechecked && !stopped)
        if (!due && !(await pullRequestsOf(s)).some((w) => w.prs.length)) return
        const fingerprint = await ctx.fingerprint(s).catch(() => undefined)
        if (due && !fingerprint) {
          reviewErrors.set(s.id, GATE_UNCHECKED)
          changed(s.projectId)
          return
        }
        const changes = await changesOf(s.id)
        if (!diffText(changes)) {
          if (due) {
            reviewErrors.set(s.id, changes.find((c) => c.error)?.error ?? 'No changes to review')
            changed(s.projectId)
          }
          return
        }
        const hash = createHash('sha256').update(JSON.stringify(changes)).digest('hex')
        const auto = autoOf(s)
        if (due && fingerprint && fingerprint === auto.fingerprint) {
          auto.gateFrom = size
          const declined =
            !auto.stopped && !!s.reviewRounds?.at(-1)?.sent && auto.declined !== fingerprint
          if (declined) auto.declined = fingerprint
          await persist()
          if (declined)
            ctx.notifyWaiting(
              s,
              ticketKey,
              "Claude waits for you: it didn't change the code after the review's High finding"
            )
          return
        }
        if ((!due && auto.reviewed === hash) || reviewing.has(s.id)) return
        const at = await ctx.entryCount(s.id).catch(() => undefined)
        if (reviewing.has(s.id)) return
        if (gated) {
          if (auto.stopped === 'clean') {
            delete auto.stopped
            auto.rounds = 0
          }
          // Without a fingerprint, the switch turned on again and this is the denial already asked about.
          if (auto.fingerprint) delete auto.prAsked
          delete auto.rechecked
        }
        if (recheckedHead) {
          const { head, tries } = auto.rechecked ?? {}
          auto.rechecked = {
            head: recheckedHead,
            tries: head === recheckedHead ? (tries ?? 0) + 1 : 1
          }
        }
        if (due) delete auto.declined
        round = {
          ...(at !== undefined && { at }),
          round: (recheckedHead ? 0 : auto.rounds) + 1,
          startedAt: now().toISOString(),
          files: changes.reduce((n, c) => n + c.files.length, 0)
        }
        s.reviewRounds = [...(s.reviewRounds ?? []), round].slice(-KEPT_ROUNDS)
        const review = reviewOf(s, true).finally(endReview)
        review.catch(() => undefined)
        if (ctx.roundStarted(s, ticketKey)) inRound.add(s.id)
        void persist().catch(() => undefined)
        changed(s.projectId)
        const proposals = await review
        round.found = proposals.length
        if (!autoOn(s) || s.autoReview !== auto) {
          round.error = autoOn(s)
            ? 'Automatic review was turned off and on again.'
            : 'Automatic review was turned off.'
          return
        }
        auto.rounds = round.round
        auto.reviewed = hash
        if (fingerprint) auto.fingerprint = fingerprint
        unread.delete(s.id)
        const autopilot = projectById(s.projectId).autopilot
        const undecided = autopilot
          ? ctx
              .findings()
              .filter((f) => f.sessionId === s.id && f.source === 'review' && f.proposed)
          : proposals
        const high = undecided.filter((f) => f.severity === 'high' && (autopilot || f.path))
        for (const f of high) delete f.proposed
        if (autopilot) {
          const kept = undecided.filter((f) => f.severity !== 'high')
          for (const f of kept) {
            delete f.proposed
            f.checked = false
          }
          ctx.setFindings(
            ctx
              .findings()
              .filter(
                (f) =>
                  f.sessionId !== s.id ||
                  f.source !== 'review' ||
                  f.proposed ||
                  f.checked ||
                  f.sentAt ||
                  kept.includes(f) ||
                  !kept.some((k) => sameLines(k, f))
              )
          )
        }
        if (pushed && !high.length) auto.pushWanted = fingerprint
        else if (gated) delete auto.pushWanted
        if (!high.length) auto.stopped = 'clean'
        else if (auto.rounds >= AUTO_REVIEW_ROUNDS) auto.stopped = 'rounds'
        else delete auto.stopped
        if (gated) auto.gateFrom = high.length && !auto.stopped ? from : size
        await persist()
        changed(s.projectId)
        const ids = high.map((f) => f.id)
        if (ids.length && autoOn(s) && (await quiet(s)))
          await sendTo(s, ids, true).catch(() => undefined)
        round.sent = high.filter((f) => f.sentAt).length
        const waiting = waitingFor(s)
        round.waiting = waiting
        if (waiting)
          ctx.notifyWaiting(
            s,
            ticketKey,
            `${waiting} review ${waiting === 1 ? 'proposal' : 'proposals'} waiting`
          )
      } catch (err) {
        const why = redact(oneLine(messageOf(err))).replace(/^Review failed: /, '')
        if (round) round.error = `The review failed: ${why}`.slice(0, 300)
      } finally {
        endReview()
        autoRunning.delete(s.id)
        ctx.roundEnded(s, !round || (!round.sent && !round.waiting))
        if (round) {
          round.endedAt = now().toISOString()
          await persist().catch(() => undefined)
          changed(s.projectId)
        }
        await syncGate(s)
      }
    },

    async autoPrFindings(s) {
      if (!autoOn(s)) return
      if (addingPr.has(s.id)) return void again.add(s.id)
      addingPr.add(s.id)
      try {
        do {
          again.delete(s.id)
          await addPrFindings(s)
        } while (again.has(s.id) && autoOn(s))
      } finally {
        addingPr.delete(s.id)
        again.delete(s.id)
      }
    },

    async setAutoReview(sessionId, on) {
      const s = sessionById(sessionId)
      if (typeof on !== 'boolean') throw new Error('Not a valid setting')
      if (!s.ticketKey) throw new Error('Only a ticket session has a review')
      if (s.removedAt) throw new Error('The worktree was removed')
      const added = s.autoReview?.added
      const { checkSends, prAsked } = s.autoReview ?? {}
      s.autoReview = on
        ? {
            on,
            rounds: 0,
            ...(added && { added }),
            ...(checkSends && { checkSends }),
            ...(prAsked && { prAsked })
          }
        : { ...autoOf(s), on }
      await persist()
      changed(s.projectId)
      await syncGate(s)
    },

    async setContinueAfterLimit(sessionId, on) {
      const s = sessionById(sessionId)
      if (typeof on !== 'boolean') throw new Error('Not a valid setting')
      if (s.removedAt) throw new Error('The worktree was removed')
      const before = s.continueAfterLimit
      s.continueAfterLimit = on
      await persist().catch((err) => {
        s.continueAfterLimit = before
        throw err
      })
      changed(s.projectId)
    },

    async findings(sessionId) {
      const s = sessionById(sessionId)
      const reviewError = reviewErrors.get(sessionId)
      const auto = autoOn(s) || s.autoReview?.on === false
      return {
        findings: ctx.findings().filter((f) => f.sessionId === sessionId),
        reviewing: reviewing.has(sessionId),
        ...(s.reviews && { reviews: s.reviews }),
        ...(reviewError !== undefined && { reviewError }),
        ...(auto && { auto: s.autoReview ?? { rounds: 0 } }),
        ...(autoRunning.has(sessionId) && reviewing.has(sessionId) && { autoReviewing: true }),
        ...(s.autoReview?.held
          ? {
              gate: s.autoReview.stopped === 'rounds' ? ('capped' as const) : ('held' as const)
            }
          : reviewedGates.has(sessionId) && { gate: 'open' as const })
      }
    },

    async addFinding(sessionId, f) {
      const s = sessionById(sessionId)
      const text = f.text.trim()
      if (!text) throw new Error('Enter a finding')
      const { source, worktree, path, start, anchor } = f
      const end = f.end ?? start
      const line = (n: unknown): boolean => Number.isInteger(n) && (n as number) > 0
      if (
        source !== 'you' ||
        (start === undefined
          ? f.end !== undefined
          : !line(start) || !line(end) || (end as number) < start)
      )
        throw new Error('Not a valid finding')
      if (worktree !== undefined && !s.worktrees.includes(worktree))
        throw new Error('Not a worktree of this session')
      if (
        path !== undefined &&
        (!worktree || isAbsolute(path) || !resolve(worktree, path).startsWith(`${worktree}/`))
      )
        throw new Error('Not a file in this worktree')
      const added: Finding = {
        id: randomUUID(),
        sessionId,
        source,
        text,
        ...(worktree !== undefined && { worktree }),
        ...(path !== undefined && { path }),
        ...(start !== undefined && { start, end }),
        ...(anchor !== undefined && { anchor }),
        checked: true
      }
      ctx.setFindings([...ctx.findings(), added])
      await persist()
      changed(s.projectId)
      return added
    },

    async updateFinding(sessionId, id, patch) {
      const s = sessionById(sessionId)
      const f = findingById(sessionId, id)
      if (patch.checked !== undefined) f.checked = patch.checked
      if (patch.kept) delete f.proposed
      await persist()
      changed(s.projectId)
      await syncGate(s)
    },

    async removeFinding(sessionId, id) {
      const s = sessionById(sessionId)
      const f = ctx.findings().find((x) => x.sessionId === sessionId && x.id === id)
      if (!f) return
      ctx.setFindings(ctx.findings().filter((x) => x !== f))
      await persist()
      changed(s.projectId)
      await syncGate(s)
    },

    async review(sessionId) {
      return (await reviewOf(sessionById(sessionId))).length
    },

    async sendFindings(sessionId, ids) {
      await sendTo(sessionById(sessionId), ids)
    },

    async addCheck(sessionId, repo, jobId, name) {
      return checkTo(sessionById(sessionId), repo, jobId, name)
    },

    async addThread(sessionId, repo, threadId) {
      return threadTo(sessionById(sessionId), repo, threadId)
    },

    async pullRequests(sessionId) {
      return (await pullRequestsOf(sessionById(sessionId))).flatMap((w) => w.prs)
    }
  }
  return loop
}
