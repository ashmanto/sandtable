import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PASSING = {
  tmux: '',
  git: '',
  claude: '{"loggedIn":true}',
  gh: JSON.stringify({
    hosts: { 'github.com': [{ state: 'success', active: true, scopes: 'repo, project' }] }
  }),
  linear: 'lin_api_e2e',
  acli: ''
}

/** A spec's temporary folders: `make` creates one, `clean` removes every one it made. */
export function tempDirs(): { make(prefix: string): string; clean(): void } {
  const made: string[] = []
  return {
    make: (prefix) => {
      const dir = mkdtempSync(join(tmpdir(), prefix))
      made.push(dir)
      return dir
    },
    clean: () => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
  }
}

/** Writes into `dir` a stand-in for each tool Sandtable checks, each giving its passing answer, plus `extra` scripts by name. */
export function writeTools(dir: string, extra: Record<string, string> = {}): string {
  for (const [tool, out] of Object.entries(PASSING))
    writeFileSync(join(dir, tool), `#!/bin/sh\nprintf '%s' '${out}'\n`, { mode: 0o755 })
  for (const [tool, script] of Object.entries(extra))
    writeFileSync(join(dir, tool), script, { mode: 0o755 })
  return dir
}

/** The environment of a test run: this process's, in test mode with tools from `toolsPath`, then `env`, leaving out what it unsets. */
export const testEnv = (
  toolsPath: string,
  env: Record<string, string | undefined> = {}
): Record<string, string> =>
  Object.fromEntries(
    Object.entries({
      ...process.env,
      SANDTABLE_E2E: '1',
      SANDTABLE_TOOLS_PATH: toolsPath,
      ...env
    }).filter(([, v]) => v !== undefined)
  ) as Record<string, string>
