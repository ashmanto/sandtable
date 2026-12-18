import { createHash, timingSafeEqual } from 'crypto'
import type { PhoneDevice } from '../../shared/types'

const CODE_MS = 10 * 60_000
const TRIES = 5
const SEEN_MS = 60_000

/** The paired device's cookie; `__Host-` keeps a page elsewhere on the tailnet from setting or shadowing it. */
export const DEVICE_COOKIE = '__Host-sandtable_device'

const sha256 = (s: string): Buffer => createHash('sha256').update(s).digest()

const same = (a: Buffer, b: Buffer): boolean => a.length === b.length && timingSafeEqual(a, b)

/** Whether a request's `Host` is the Mac's loopback address with a port, or one of `names`. */
export function allowedHost(host: string, names: string[]): boolean {
  const [, name, port] = /^([^:]*)(?::(\d+))?$/.exec(host) ?? []
  if (name === '127.0.0.1' || name === 'localhost') return port !== undefined
  return name !== undefined && names.includes(name)
}

/** Pairing codes and the paired devices' cookies. */
export type PhoneAuth = {
  /** A 6-digit code that pairs one device within 10 minutes, replacing any earlier code. */
  newCode(): { code: string; expiresAt: string }
  /** The new device's token when `code` is the live code, or null. */
  pair(code: string, name: string): string | null
  /** The paired device a `Cookie` header names, marking it seen. */
  deviceOf(cookieHeader?: string): PhoneDevice | undefined
  remove(id: string): void
  allowedHost: typeof allowedHost
}

/** The phone server's auth over the saved devices. */
export function createPhoneAuth(deps: {
  devices(): PhoneDevice[]
  save(d: PhoneDevice[]): void
  now(): Date
  random(n: number): Buffer
}): PhoneAuth {
  let live: { hash: Buffer; expires: number; wrong: number } | undefined

  return {
    newCode: () => {
      const code = String(deps.random(4).readUInt32BE() % 1_000_000).padStart(6, '0')
      const expires = deps.now().getTime() + CODE_MS
      live = { hash: sha256(code), expires, wrong: 0 }
      return { code, expiresAt: new Date(expires).toISOString() }
    },
    pair: (code, name) => {
      if (!live || deps.now().getTime() >= live.expires) {
        live = undefined
        return null
      }
      if (!same(sha256(code), live.hash)) {
        if (++live.wrong >= TRIES) live = undefined
        return null
      }
      live = undefined
      const token = deps.random(32).toString('base64url')
      const device = {
        id: deps.random(8).toString('hex'),
        name,
        hash: sha256(token).toString('hex'),
        pairedAt: deps.now().toISOString()
      }
      deps.save([...deps.devices(), device])
      return token
    },
    deviceOf: (cookieHeader) => {
      const token = new RegExp(`(?:^|;\\s*)${DEVICE_COOKIE}=([^;]*)`).exec(cookieHeader ?? '')?.[1]
      if (!token) return undefined
      const hash = sha256(token)
      const devices = deps.devices()
      const device = devices.find((d) => same(Buffer.from(d.hash, 'hex'), hash))
      if (!device) return undefined
      const now = deps.now()
      if (device.lastSeen && now.getTime() - Date.parse(device.lastSeen) < SEEN_MS) return device
      const seen = { ...device, lastSeen: now.toISOString() }
      deps.save(devices.map((d) => (d === device ? seen : d)))
      return seen
    },
    remove: (id) => deps.save(deps.devices().filter((d) => d.id !== id)),
    allowedHost
  }
}
