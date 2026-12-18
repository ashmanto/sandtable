import { createHash, randomBytes } from 'crypto'
import { describe, expect, it } from 'vitest'
import type { PhoneDevice } from '../../shared/types'
import { allowedHost, createPhoneAuth } from './auth'

const setup = (
  start: PhoneDevice[] = []
): {
  auth: ReturnType<typeof createPhoneAuth>
  saved: () => PhoneDevice[]
  saves: () => number
  later: (ms: number) => void
} => {
  let devices = start
  let saves = 0
  let now = new Date('2026-12-17T10:00:00Z')
  const auth = createPhoneAuth({
    devices: () => devices,
    save: (d) => void ((devices = d), saves++),
    now: () => now,
    random: randomBytes
  })
  return {
    auth,
    saved: () => devices,
    saves: () => saves,
    later: (ms) => void (now = new Date(now.getTime() + ms))
  }
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex')

describe('createPhoneAuth', () => {
  it('makes a 6-digit code that lasts 10 minutes and pairs once', () => {
    const { auth } = setup()
    const { code, expiresAt } = auth.newCode()
    expect(code).toMatch(/^\d{6}$/)
    expect(expiresAt).toBe('2026-12-17T10:10:00.000Z')
    expect(auth.pair(code, 'iPhone')).toEqual(expect.any(String))
    expect(auth.pair(code, 'iPhone')).toBeNull()
  })

  it('refuses a code after 10 minutes', () => {
    const { auth, later } = setup()
    const { code } = auth.newCode()
    later(10 * 60_000)
    expect(auth.pair(code, 'iPhone')).toBeNull()
  })

  it('kills the code on the 5th wrong try', () => {
    const { auth } = setup()
    const { code } = auth.newCode()
    const wrong = code === '000000' ? '000001' : '000000'
    for (let i = 0; i < 4; i++) expect(auth.pair(wrong, 'iPhone')).toBeNull()
    expect(auth.pair(code, 'iPhone')).toEqual(expect.any(String))

    const next = auth.newCode().code
    const miss = next === '000000' ? '000001' : '000000'
    for (let i = 0; i < 5; i++) expect(auth.pair(miss, 'iPhone')).toBeNull()
    expect(auth.pair(next, 'iPhone')).toBeNull()
  })

  it('refuses everything with no code made', () => {
    expect(setup().auth.pair('123456', 'iPhone')).toBeNull()
  })

  it('gives a 43-character base64url token and saves only its SHA-256', () => {
    const { auth, saved } = setup()
    const token = auth.pair(auth.newCode().code, 'iPad')!
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(saved()).toEqual([
      {
        id: expect.any(String),
        name: 'iPad',
        hash: sha256(token),
        pairedAt: '2026-12-17T10:00:00.000Z'
      }
    ])
    expect(JSON.stringify(saved())).not.toContain(token)
  })

  it('finds the device by its cookie and marks it seen at most once a minute', () => {
    const { auth, saved, saves, later } = setup()
    const token = auth.pair(auth.newCode().code, 'iPhone')!
    const before = saves()
    const cookie = `theme=dark; __Host-sandtable_device=${token}`
    expect(auth.deviceOf(cookie)).toMatchObject({ name: 'iPhone' })
    expect(saved()[0].lastSeen).toBe('2026-12-17T10:00:00.000Z')
    later(30_000)
    auth.deviceOf(cookie)
    expect(saves()).toBe(before + 1)
    later(30_000)
    auth.deviceOf(cookie)
    expect(saves()).toBe(before + 2)
    expect(saved()[0].lastSeen).toBe('2026-12-17T10:01:00.000Z')
  })

  it('finds nothing without a cookie, for a wrong token, or for a removed device', () => {
    const odd = { id: 'x', name: 'Phone', hash: 'not hex', pairedAt: '2026-01-01T00:00:00.000Z' }
    const { auth, saved } = setup([odd])
    const token = auth.pair(auth.newCode().code, 'iPhone')!
    expect(auth.deviceOf(undefined)).toBeUndefined()
    expect(auth.deviceOf('__Host-sandtable_device=nope')).toBeUndefined()
    expect(auth.deviceOf(`other_device=${token}`)).toBeUndefined()
    auth.remove(saved()[1].id)
    expect(auth.deviceOf(`__Host-sandtable_device=${token}`)).toBeUndefined()
    expect(saved()).toEqual([odd])
  })
})

describe('allowedHost', () => {
  it('allows the loopback address with its port and the given names', () => {
    expect(allowedHost('127.0.0.1:51234', [])).toBe(true)
    expect(allowedHost('localhost:51234', [])).toBe(true)
    expect(allowedHost('mac.tail1.ts.net:8443', ['mac.tail1.ts.net'])).toBe(true)
    expect(allowedHost('mac.tail1.ts.net', ['mac.tail1.ts.net'])).toBe(true)
  })

  it('refuses any other host', () => {
    expect(allowedHost('evil.com', ['mac.tail1.ts.net'])).toBe(false)
    expect(allowedHost('evil.com:8443', ['mac.tail1.ts.net'])).toBe(false)
    expect(allowedHost('mac.tail1.ts.net.evil.com', ['mac.tail1.ts.net'])).toBe(false)
    expect(allowedHost('127.0.0.1.evil.com:80', [])).toBe(false)
    expect(allowedHost('', [])).toBe(false)
  })
})
