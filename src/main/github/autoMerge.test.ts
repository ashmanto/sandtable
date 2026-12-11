import { describe, expect, it, vi } from 'vitest'
import type { RunFn } from '../env/tools'
import { autoMerge, mergePullRequest } from './autoMerge'

const repo = {
  allow_auto_merge: true,
  allow_squash_merge: true,
  allow_merge_commit: true,
  allow_rebase_merge: true,
  default_branch: 'main'
}
const classic = (contexts: string[], enforcement_level = 'non_admins'): object => ({
  protected: contexts.length > 0,
  protection: { required_status_checks: { enforcement_level, contexts } }
})
const checksRule = {
  type: 'required_status_checks',
  parameters: { required_status_checks: [{ context: 'test' }] }
}
const methodsRule = (allowed_merge_methods: string[]): object => ({
  type: 'pull_request',
  parameters: { allowed_merge_methods }
})

const answers = (r: object, branch: object, rules: object[]): RunFn =>
  vi.fn(async (_gh: string, args: string[]) => {
    const path = args[1]
    const json = path.includes('/rules/') ? rules : path.includes('/branches/') ? branch : r
    return { stdout: JSON.stringify(json), stderr: '', code: 0 }
  })

describe('autoMerge', () => {
  it('reads the repo, its default branch, and the branch rules with gh api', async () => {
    const run = answers(repo, classic(['test']), [])
    await autoMerge(run, '/bin/gh', 'o/r')
    expect(vi.mocked(run).mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['/bin/gh', ['api', 'repos/o/r']],
      ['/bin/gh', ['api', 'repos/o/r/branches/main']],
      ['/bin/gh', ['api', 'repos/o/r/rules/branches/main?per_page=100']]
    ])
  })

  it.each([
    ['classic branch protection', classic(['test']), []],
    ['a ruleset', classic([]), [checksRule]]
  ])('takes required checks from %s', async (_, branch, rules) => {
    expect(await autoMerge(answers(repo, branch, rules), 'gh', 'o/r')).toEqual({
      method: 'squash',
      base: 'main',
      auto: true
    })
  })

  it.each([
    [{ allow_squash_merge: false }, [], 'merge'],
    [{ allow_squash_merge: false, allow_merge_commit: false }, [], 'rebase'],
    [{}, [methodsRule(['merge', 'rebase'])], 'merge'],
    [{ allow_merge_commit: false }, [methodsRule(['merge', 'rebase'])], 'rebase'],
    [{ allow_squash_merge: false }, [{ type: 'required_linear_history' }], 'rebase']
  ])(
    'picks squash, then merge, then rebase, as the repo %j and rules allow',
    async (over, rules, method) => {
      const run = answers({ ...repo, ...over }, classic(['test']), rules)
      expect(await autoMerge(run, 'gh', 'o/r')).toEqual({ method, base: 'main', auto: true })
    }
  )

  it.each([
    ['auto-merge is off', { ...repo, allow_auto_merge: false }, classic(['test']), []],
    ['no branch requires checks', repo, classic([]), []],
    ['classic checks are not enforced', repo, classic(['test'], 'off'), []],
    [
      'a ruleset lists none',
      repo,
      { protected: false },
      [{ type: 'required_status_checks', parameters: { required_status_checks: [] } }]
    ]
  ])("finds a method without GitHub's auto-merge when %s", async (_, r, branch, rules) => {
    expect(await autoMerge(answers(r, branch, rules), 'gh', 'o/r')).toEqual({
      method: 'squash',
      base: 'main',
      auto: false
    })
  })

  const rulesFail = (stderr: string): RunFn =>
    vi.fn(async (_gh: string, args: string[]) =>
      args[1].includes('/rules/')
        ? { stdout: '', stderr, code: 1 }
        : {
            stdout: JSON.stringify(
              args[1].includes('/branches/')
                ? classic(['test'], 'off')
                : { ...repo, allow_auto_merge: false }
            ),
            stderr: '',
            code: 0
          }
    )

  it.each([
    'gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)\n',
    'gh: Not Found (HTTP 404)\n'
  ])('reads rulesets GitHub refuses as none: %s', async (stderr) => {
    expect(await autoMerge(rulesFail(stderr), 'gh', 'o/r')).toEqual({
      method: 'squash',
      base: 'main',
      auto: false
    })
  })

  it('names the problem when reading rulesets fails another way', async () => {
    expect(await autoMerge(rulesFail('gh: Server Error (HTTP 502)\n'), 'gh', 'o/r')).toEqual({
      problem: "Couldn't read o/r's merge settings: gh: Server Error (HTTP 502)"
    })
  })

  it.each([
    [
      'the field is hidden without push access',
      { default_branch: 'main' },
      classic(['test']),
      [],
      "Reading o/r's merge settings needs push access"
    ],
    [
      'no method is allowed by both',
      { ...repo, allow_rebase_merge: false },
      classic(['test']),
      [methodsRule(['rebase'])],
      "o/r's settings and rulesets allow no merge method in common"
    ]
  ])('names the problem when %s', async (_, r, branch, rules, problem) => {
    expect(await autoMerge(answers(r, branch, rules), 'gh', 'o/r')).toEqual({ problem })
  })

  it.each(['o', 'o/r/x', '../..', 'o/r?x=1'])('refuses %s without running gh', async (name) => {
    const run = answers(repo, classic(['test']), [])
    expect(await autoMerge(run, 'gh', name)).toEqual({ problem: `${name} isn't a repo name` })
    expect(run).not.toHaveBeenCalled()
  })

  it('encodes the default branch in the paths', async () => {
    const run = answers({ ...repo, default_branch: 'release/1.0' }, classic(['test']), [])
    await autoMerge(run, 'gh', 'o/r')
    expect(
      vi
        .mocked(run)
        .mock.calls.map((c) => c[1][1])
        .slice(1)
    ).toEqual([
      'repos/o/r/branches/release%2F1.0',
      'repos/o/r/rules/branches/release%2F1.0?per_page=100'
    ])
  })

  it('names the problem when gh fails', async () => {
    const run: RunFn = vi.fn(async () => ({ stdout: '', stderr: 'HTTP 404\n', code: 1 }))
    expect(await autoMerge(run, 'gh', 'o/r')).toEqual({
      problem: "Couldn't read o/r's merge settings: HTTP 404"
    })
  })
})

describe('mergePullRequest', () => {
  it('merges the pull request with its method, pinned to the head commit', async () => {
    const run: RunFn = vi.fn(async () => ({ stdout: '', stderr: '', code: 0 }))
    await mergePullRequest(run, '/bin/gh', 'o/r', 12, 'rebase', 'abc123')
    expect(vi.mocked(run).mock.calls[0].slice(0, 2)).toEqual([
      '/bin/gh',
      ['pr', 'merge', '12', '-R', 'o/r', '--rebase', '--match-head-commit', 'abc123']
    ])
  })

  it('throws what gh says when the merge fails', async () => {
    const run: RunFn = vi.fn(async () => ({ stdout: '', stderr: 'head moved\n', code: 1 }))
    await expect(mergePullRequest(run, 'gh', 'o/r', 12, 'squash', 'abc')).rejects.toThrow(
      'head moved'
    )
  })
})
