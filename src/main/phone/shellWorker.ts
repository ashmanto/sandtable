import { createHash } from 'crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { Plugin } from 'vite'

/** The phone worker's text: this build's files and content hash, then the worker source. */
export function shellWorker(outDir: string, source: string | Buffer): string {
  const files = readdirSync(outDir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f !== 'sw.js' && statSync(join(outDir, f)).isFile())
    .map((f) => `/${f.split('\\').join('/')}`)
    .sort()
  const hash = createHash('sha256')
  for (const f of files) hash.update(f).update(readFileSync(join(outDir, f)))
  return `const FILES = ${JSON.stringify(files)}\nconst VERSION = '${hash.digest('hex').slice(0, 12)}'\n${source}`
}

/** Writes the built renderer's `sw.js` from the worker source once Vite has copied `public/`. */
export function shellWorkerPlugin(source: string): Plugin {
  let outDir = ''
  return {
    name: 'shell-worker',
    apply: 'build',
    configResolved: (config) => void (outDir = config.build.outDir),
    closeBundle: () =>
      writeFileSync(join(outDir, 'sw.js'), shellWorker(outDir, readFileSync(source)))
  }
}
