import { parseJson } from '../../shared/json'
import type { PhoneStatus, TailscaleState } from '../../shared/types'
import type { RunFn } from '../env/tools'
import { serial } from '../store'

type Found = TailscaleState & { bin?: string }

/** Asks the first binary in `bins` that runs for Tailscale's state, and names that binary. */
export async function tailscaleState(run: RunFn, bins: string[]): Promise<Found> {
  for (const bin of bins) {
    const { stdout, stderr, code } = await run(bin, ['status', '--json'])
    if (code === -1) continue
    const answer = parseJson(stdout) as
      { BackendState?: unknown; Self?: { DNSName?: unknown }; CertDomains?: unknown } | undefined
    if (!answer || typeof answer !== 'object')
      return {
        installed: true,
        signedIn: false,
        https: false,
        error: stderr.trim().split('\n')[0] || `tailscale exited with code ${code}`,
        bin
      }
    const dns = answer.Self?.DNSName
    const host = typeof dns === 'string' && dns ? dns.replace(/\.$/, '') : undefined
    return {
      installed: true,
      signedIn: answer.BackendState === 'Running',
      ...(typeof answer.BackendState === 'string' && { state: answer.BackendState }),
      https: Array.isArray(answer.CertDomains) && answer.CertDomains.length > 0,
      ...(host && { host }),
      bin
    }
  }
  return { installed: false, signedIn: false, https: false }
}

const serve = async (run: RunFn, bin: string, args: string[]): Promise<string | undefined> => {
  const { stdout, stderr, code } = await run(bin, ['serve', ...args])
  if (code === 0) return undefined
  return (
    [stdout.trim(), stderr.trim()].filter(Boolean).join('\n') ||
    `tailscale serve exited with code ${code}`
  )
}

/** Publishes `port` at the tailnet name on 8443; what tailscale said when it fails. */
export const serveOn = (run: RunFn, bin: string, port: number): Promise<string | undefined> =>
  serve(run, bin, ['--bg', '--https=8443', `http://127.0.0.1:${port}`])

/** Stops publishing 8443, leaving any other serve config alone; what tailscale said when it fails. */
export const serveOff = (run: RunFn, bin: string): Promise<string | undefined> =>
  serve(run, bin, ['--https=8443', 'off'])

/** Phone access: the server runs while the setting is on, and Tailscale publishes it when ready. */
export function phoneAccess(deps: {
  server: { listen(): Promise<number>; close(): Promise<void> }
  run: RunFn
  bins: string[]
  on(): boolean
  save(on: boolean): void
  /** Whether a run of Sandtable left 8443 published. */
  served(): boolean
  saveServed(served: boolean): void
}): {
  /** Turns phone access on at launch when the setting is on, or turns off 8443 a crashed run left published. */
  start(): Promise<void>
  status(): Promise<PhoneStatus>
  setOn(on: boolean): Promise<void>
  /** The tailnet name the server answers to besides 127.0.0.1. */
  hosts(): string[]
  /** Stops publishing, for quitting; the server closes with the app. */
  stop(): Promise<void>
} {
  const queue = serial()
  let found: Found = { installed: false, signedIn: false, https: false }
  let host: string | undefined
  let port: number | undefined
  let served: { bin: string; host?: string } | undefined
  let serveError: string | undefined
  let retry: ReturnType<typeof setTimeout> | undefined

  const read = async (): Promise<void> => {
    found = await tailscaleState(deps.run, deps.bins)
    host = found.host ?? host
  }
  const open = async (): Promise<void> => {
    clearTimeout(retry)
    serveError = undefined
    port ??= await deps.server.listen()
    await read()
    if (!served && found.bin && found.signedIn && found.https) {
      await serveOff(deps.run, found.bin)
      serveError = await serveOn(deps.run, found.bin, port)
      if (!serveError) {
        served = { bin: found.bin, host: found.host }
        deps.saveServed(true)
      }
    }
    if (!served) retry = setTimeout(() => void queue(openIfOn), 60_000).unref()
  }
  const openIfOn = async (): Promise<void> => (deps.on() ? open() : undefined)
  const unserve = async (): Promise<string | undefined> => {
    clearTimeout(retry)
    if (!served) return undefined
    const error = await serveOff(deps.run, served.bin)
    served = undefined
    if (!error) deps.saveServed(false)
    return error
  }

  return {
    start: () =>
      queue(async () => {
        if (deps.on()) return open()
        if (!deps.served()) return
        await read()
        if (found.bin && !(serveError = await serveOff(deps.run, found.bin))) deps.saveServed(false)
      }),
    setOn: (on) =>
      queue(async () => {
        if (on) {
          deps.save(true)
          return open()
        }
        serveError = await unserve()
        if (port !== undefined) await deps.server.close()
        port = undefined
        deps.save(false)
      }),
    status: () =>
      queue(async () => {
        await read()
        const { bin: _, ...tailscale } = found
        const name = served && (served.host ?? host)
        return {
          on: deps.on(),
          tailscale,
          ...(name && { address: `https://${name}:8443` }),
          ...(serveError && { serveError })
        }
      }),
    hosts: () => {
      const name = served?.host ?? host
      return name ? [name] : []
    },
    stop: () => queue(async () => void (await unserve()))
  }
}
