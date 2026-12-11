import type { RunFn } from '../env/tools'
import { parseJson } from '../../shared/json'

/* eslint-disable @typescript-eslint/no-explicit-any */
/** A `gh pr merge` method. */
export type MergeMethod = 'squash' | 'merge' | 'rebase'

const METHODS: [MergeMethod, string][] = [
  ['squash', 'allow_squash_merge'],
  ['merge', 'allow_merge_commit'],
  ['rebase', 'allow_rebase_merge']
]

/** The merge method and default branch an Autopilot pull request merges with, and whether GitHub's auto-merge merges it after required checks. */
export type AutoMerge = { method: MergeMethod; base: string; auto: boolean }

/** How an Autopilot pull request in repo merges, or why it can't. */
export async function autoMerge(
  run: RunFn,
  gh: string,
  repo: string
): Promise<AutoMerge | { problem: string }> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split('/').some((p) => /^\.+$/.test(p)))
    return { problem: `${repo} isn't a repo name` }
  const api = async (path: string): Promise<any> => {
    const { stdout, stderr, code } = await run(gh, ['api', path], undefined, 30_000)
    if (code !== 0) throw new Error(stderr.trim() || `gh exited with code ${code}`)
    return parseJson(stdout)
  }
  try {
    const r = await api(`repos/${repo}`)
    if (typeof r?.allow_auto_merge !== 'boolean')
      return { problem: `Reading ${repo}'s merge settings needs push access` }
    const branch = encodeURIComponent(r.default_branch)
    const [b, rules] = await Promise.all([
      api(`repos/${repo}/branches/${branch}`),
      api(`repos/${repo}/rules/branches/${branch}?per_page=100`).catch((err: Error) => {
        if (/\(HTTP 40[34]\)/.test(err.message)) return []
        throw err
      })
    ])
    const list: any[] = Array.isArray(rules) ? rules : []
    const classic = b?.protection?.required_status_checks
    const required =
      (classic?.enforcement_level !== 'off' && classic?.contexts?.length > 0) ||
      list.some(
        (x) =>
          x?.type === 'required_status_checks' && x.parameters?.required_status_checks?.length > 0
      )
    const allowed = list
      .filter(
        (x) => x?.type === 'pull_request' && Array.isArray(x.parameters?.allowed_merge_methods)
      )
      .map((x) => x.parameters.allowed_merge_methods as string[])
    const linear = list.some((x) => x?.type === 'required_linear_history')
    const found = METHODS.find(
      ([m, flag]) =>
        r[flag] === true && allowed.every((a) => a.includes(m)) && !(linear && m === 'merge')
    )
    return found
      ? { method: found[0], base: r.default_branch, auto: r.allow_auto_merge && required }
      : { problem: `${repo}'s settings and rulesets allow no merge method in common` }
  } catch (err) {
    return { problem: `Couldn't read ${repo}'s merge settings: ${(err as Error).message}` }
  }
}

/** Merges pull request `number` in repo with `method`, only while its head is still `head`. */
export async function mergePullRequest(
  run: RunFn,
  gh: string,
  repo: string,
  number: number,
  method: MergeMethod,
  head: string
): Promise<void> {
  const { stderr, code } = await run(
    gh,
    ['pr', 'merge', String(number), '-R', repo, `--${method}`, '--match-head-commit', head],
    undefined,
    60_000
  )
  if (code !== 0) throw new Error(stderr.trim() || `gh exited with code ${code}`)
}
