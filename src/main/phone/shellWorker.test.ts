import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { shellWorker } from './shellWorker'

const build = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'shell-'))
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'index.html'), '<html>')
  writeFileSync(join(dir, 'assets/a.js'), 'a')
  writeFileSync(join(dir, 'icon-192.png'), 'png')
  writeFileSync(join(dir, 'sw.js'), 'stale')
  return dir
}

const field = (text: string, name: string): string =>
  new Function(`${text.split('\n// end')[0]}; return ${name}`)()

describe('shellWorker', () => {
  it('lists every file of the build but the worker', () => {
    const text = shellWorker(build(), '// end\nSOURCE')
    expect(field(text, 'FILES')).toEqual(['/assets/a.js', '/icon-192.png', '/index.html'])
    expect(text.endsWith('SOURCE')).toBe(true)
  })

  it("changes its version when any file's contents change", () => {
    const dir = build()
    const version = (): string => field(shellWorker(dir, '// end'), 'VERSION')
    const first = version()
    writeFileSync(join(dir, 'index.html'), '<html>')
    expect(version()).toBe(first)
    writeFileSync(join(dir, 'index.html'), '<html class="x">')
    expect(version()).not.toBe(first)
  })
})
