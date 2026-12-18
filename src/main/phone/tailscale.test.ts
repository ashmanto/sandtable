import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { RunFn } from '../env/tools'
import { phoneAccess, serveOff, serveOn, tailscaleState } from './tailscale'

const APP = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
const BINS = ['tailscale', APP]

const status = (over: object = {}): string =>
  JSON.stringify({
    BackendState: 'Running',
    Self: { DNSName: 'mac.tail1234.ts.net.' },
    CertDomains: ['mac.tail1234.ts.net'],
    ...over
  })

function fakeRun(
  answers: {
    installed?: string[]
    status?: string
    serve?: { stdout?: string; code: number }
    off?: { stderr?: string; code: number }
  } = {}
): Mock<RunFn> & { calls: [string, string[]][] } {
  const calls: [string, string[]][] = []
  const run = vi.fn<RunFn>(async (file, args) => {
    calls.push([file, args])
    if (!(answers.installed ?? BINS).includes(file))
      return { stdout: '', stderr: `spawn ${file} ENOENT`, code: -1 }
    if (args[0] === 'status') return { stdout: answers.status ?? status(), stderr: '', code: 0 }
    if (args.at(-1) === 'off')
      return { stdout: '', stderr: '', ...answers.off, code: answers.off?.code ?? 0 }
    return { stdout: '', stderr: '', ...answers.serve, code: answers.serve?.code ?? 0 }
  })
  return Object.assign(run, { calls })
}

describe('tailscaleState', () => {
  it('reports Tailscale missing when no binary runs', async () => {
    expect(await tailscaleState(fakeRun({ installed: [] }), BINS)).toEqual({
      installed: false,
      signedIn: false,
      https: false
    })
  })

  it('falls back to the app’s binary', async () => {
    const run = fakeRun({ installed: [APP] })
    expect(await tailscaleState(run, BINS)).toMatchObject({ installed: true, bin: APP })
    expect(run.calls.at(-1)).toEqual([APP, ['status', '--json']])
  })

  it('reports signed out', async () => {
    const run = fakeRun({ status: status({ BackendState: 'NeedsLogin' }) })
    expect(await tailscaleState(run, BINS)).toMatchObject({ installed: true, signedIn: false })
  })

  it.each(['Stopped', 'NeedsMachineAuth'])('carries the %s state', async (state) => {
    const run = fakeRun({ status: status({ BackendState: state }) })
    expect(await tailscaleState(run, BINS)).toMatchObject({ signedIn: false, state })
  })

  it('reports HTTPS certificates off', async () => {
    const run = fakeRun({ status: status({ CertDomains: null }) })
    expect(await tailscaleState(run, BINS)).toMatchObject({ signedIn: true, https: false })
  })

  it('reads the host without the trailing dot', async () => {
    expect(await tailscaleState(fakeRun(), BINS)).toEqual({
      installed: true,
      signedIn: true,
      state: 'Running',
      https: true,
      host: 'mac.tail1234.ts.net',
      bin: 'tailscale'
    })
  })

  it('reports what tailscale said when its status isn’t JSON', async () => {
    const run: RunFn = async () => ({ stdout: '', stderr: 'daemon not running\nmore', code: 1 })
    expect(await tailscaleState(run, BINS)).toMatchObject({
      installed: true,
      signedIn: false,
      error: 'daemon not running'
    })
  })
})

describe('serve', () => {
  it('publishes the port on 8443', async () => {
    const run = fakeRun()
    expect(await serveOn(run, 'tailscale', 5123)).toBeUndefined()
    expect(run.calls).toEqual([
      ['tailscale', ['serve', '--bg', '--https=8443', 'http://127.0.0.1:5123']]
    ])
  })

  it('returns what tailscale said when serve fails', async () => {
    const run = fakeRun({ serve: { stdout: 'Serve is not enabled on your tailnet.', code: 1 } })
    expect(await serveOn(run, 'tailscale', 5123)).toBe('Serve is not enabled on your tailnet.')
  })

  it('turns 8443 off', async () => {
    const run = fakeRun()
    expect(await serveOff(run, 'tailscale')).toBeUndefined()
    expect(run.calls).toEqual([['tailscale', ['serve', '--https=8443', 'off']]])
  })

  it('returns what tailscale said when turning 8443 off fails', async () => {
    const run = fakeRun({ off: { stderr: 'permission denied', code: 1 } })
    expect(await serveOff(run, 'tailscale')).toBe('permission denied')
  })
})

function access(
  run: RunFn,
  on = false,
  port = 5123,
  wasServed = false
): {
  phone: ReturnType<typeof phoneAccess>
  server: { listen: Mock<() => Promise<number>>; close: Mock<() => Promise<void>> }
  order: string[]
} {
  const order: string[] = []
  let setting = on
  const server = {
    listen: vi.fn(async () => (order.push('listen'), port)),
    close: vi.fn(async () => void order.push('close'))
  }
  const phone = phoneAccess({
    server,
    run,
    bins: BINS,
    on: () => setting,
    save: (value) => void order.push(`save ${(setting = value)}`),
    served: () => wasServed,
    saveServed: (value) => void order.push(`served ${(wasServed = value)}`)
  })
  return { phone, server, order }
}

const serves = (run: { calls: [string, string[]][] }): string[][] =>
  run.calls.filter(([, args]) => args[0] === 'serve').map(([, args]) => args)

describe('phoneAccess', () => {
  it('serves the new port after a restart', async () => {
    const run = fakeRun()
    await access(run, true, 5123).phone.start()
    await access(run, true, 6001).phone.start()
    expect(serves(run)).toEqual([
      ['serve', '--https=8443', 'off'],
      ['serve', '--bg', '--https=8443', 'http://127.0.0.1:5123'],
      ['serve', '--https=8443', 'off'],
      ['serve', '--bg', '--https=8443', 'http://127.0.0.1:6001']
    ])
  })

  it('starts nothing at launch while off', async () => {
    const run = fakeRun()
    const { phone, server } = access(run)
    await phone.start()
    expect(server.listen).not.toHaveBeenCalled()
    expect(run.calls).toEqual([])
  })

  it('turns on: saves, listens, then serves and shows the address', async () => {
    const run = fakeRun()
    const { phone, order } = access(run)
    await phone.setOn(true)
    expect(order).toEqual(['save true', 'listen', 'served true'])
    expect(serves(run)).toEqual([
      ['serve', '--https=8443', 'off'],
      ['serve', '--bg', '--https=8443', 'http://127.0.0.1:5123']
    ])
    expect(await phone.status()).toEqual({
      on: true,
      tailscale: {
        installed: true,
        signedIn: true,
        state: 'Running',
        https: true,
        host: 'mac.tail1234.ts.net'
      },
      address: 'https://mac.tail1234.ts.net:8443'
    })
    expect(phone.hosts()).toEqual(['mac.tail1234.ts.net'])
  })

  it('keeps the server running without Tailscale', async () => {
    const run = fakeRun({ installed: [] })
    const { phone, order } = access(run)
    await phone.setOn(true)
    expect(order).toEqual(['save true', 'listen'])
    expect(await phone.status()).toEqual({
      on: true,
      tailscale: { installed: false, signedIn: false, https: false }
    })
    expect(phone.hosts()).toEqual([])
  })

  it('does not serve while signed out', async () => {
    const run = fakeRun({ status: status({ BackendState: 'NeedsLogin' }) })
    await access(run).phone.setOn(true)
    expect(serves(run)).toEqual([])
  })

  it('keeps the server running and reports a serve failure', async () => {
    const run = fakeRun({ serve: { stdout: 'Serve is not enabled on your tailnet.', code: 1 } })
    const { phone, server } = access(run)
    await phone.setOn(true)
    expect(server.close).not.toHaveBeenCalled()
    expect(await phone.status()).toMatchObject({
      on: true,
      serveError: 'Serve is not enabled on your tailnet.'
    })
    expect((await phone.status()).address).toBeUndefined()
  })

  it('turning on again retries serve without listening twice', async () => {
    const run = fakeRun({ installed: [] })
    const { phone, server } = access(run)
    await phone.setOn(true)
    run.mockImplementation(fakeRun())
    await phone.setOn(true)
    expect(server.listen).toHaveBeenCalledTimes(1)
    expect((await phone.status()).address).toBe('https://mac.tail1234.ts.net:8443')
  })

  it('turns off: serve off, then close, then save', async () => {
    const run = fakeRun()
    const { phone, order } = access(run)
    await phone.setOn(true)
    order.length = 0
    await phone.setOn(false)
    expect(serves(run).at(-1)).toEqual(['serve', '--https=8443', 'off'])
    expect(order).toEqual(['served false', 'close', 'save false'])
    expect(await phone.status()).not.toHaveProperty('address')
  })

  it('shows a failure to turn serve off and keeps the served flag', async () => {
    const run = fakeRun()
    const { phone, order } = access(run)
    await phone.setOn(true)
    run.mockImplementation(fakeRun({ off: { stderr: 'permission denied', code: 1 } }))
    order.length = 0
    await phone.setOn(false)
    expect(order).toEqual(['close', 'save false'])
    expect(await phone.status()).toMatchObject({ on: false, serveError: 'permission denied' })
  })

  it('turns off a leftover 8443 entry at launch while off, then clears the flag', async () => {
    const run = fakeRun()
    const { phone, server, order } = access(run, false, 5123, true)
    await phone.start()
    expect(serves(run)).toEqual([['serve', '--https=8443', 'off']])
    expect(order).toEqual(['served false'])
    expect(server.listen).not.toHaveBeenCalled()
  })

  it('stop turns serve off only while serving', async () => {
    const run = fakeRun()
    const { phone } = access(run)
    await phone.stop()
    expect(serves(run)).toEqual([])
    await phone.setOn(true)
    await phone.stop()
    expect(serves(run).at(-1)).toEqual(['serve', '--https=8443', 'off'])
  })

  it('keeps answering the served name and turns serve off after a failed read', async () => {
    const answers: Parameters<typeof fakeRun>[0] = {}
    const run = fakeRun(answers)
    const { phone } = access(run)
    await phone.setOn(true)
    answers.status = 'failed to connect to local tailscaled'
    await phone.status()
    expect(phone.hosts()).toEqual(['mac.tail1234.ts.net'])
    answers.installed = []
    await phone.status()
    expect(phone.hosts()).toEqual(['mac.tail1234.ts.net'])
    await phone.setOn(false)
    expect(run.calls.at(-1)).toEqual(['tailscale', ['serve', '--https=8443', 'off']])
  })

  it('stop waits for a serve in progress, then turns it off', async () => {
    const base = fakeRun()
    let release = (): void => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    const run: RunFn = async (file, args) => {
      if (args[1] === '--bg') await gate
      return base(file, args)
    }
    const { phone } = access(run)
    const on = phone.setOn(true)
    await vi.waitFor(() => expect(base.calls.at(-1)?.[1]).toEqual(['serve', '--https=8443', 'off']))
    const stopped = phone.stop()
    release()
    await Promise.all([on, stopped])
    expect(serves(base).at(-1)).toEqual(['serve', '--https=8443', 'off'])
  })

  describe('retrying serve', () => {
    afterEach(() => void vi.useRealTimers())

    it('retries every minute while on and not served, clearing a stale error', async () => {
      vi.useFakeTimers()
      const answers: Parameters<typeof fakeRun>[0] = {
        serve: { stdout: 'Serve is not enabled on your tailnet.', code: 1 }
      }
      const run = fakeRun(answers)
      const { phone } = access(run, true, 5123)
      await phone.start()
      expect((await phone.status()).serveError).toBe('Serve is not enabled on your tailnet.')
      answers.status = status({ BackendState: 'NeedsLogin' })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await phone.status()).not.toHaveProperty('serveError')
      answers.status = undefined
      answers.serve = undefined
      run.calls.length = 0
      await vi.advanceTimersByTimeAsync(60_000)
      expect(serves(run)).toEqual([
        ['serve', '--https=8443', 'off'],
        ['serve', '--bg', '--https=8443', 'http://127.0.0.1:5123']
      ])
      expect((await phone.status()).address).toBe('https://mac.tail1234.ts.net:8443')
    })

    it('stops retrying once turned off', async () => {
      vi.useFakeTimers()
      const run = fakeRun({ status: status({ BackendState: 'NeedsLogin' }) })
      const { phone, server } = access(run, true)
      await phone.start()
      await phone.setOn(false)
      run.calls.length = 0
      await vi.advanceTimersByTimeAsync(180_000)
      expect(run.calls).toEqual([])
      expect(server.listen).toHaveBeenCalledTimes(1)
    })
  })
})
