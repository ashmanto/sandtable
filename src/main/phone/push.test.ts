import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  verify,
  type webcrypto
} from 'crypto'
import { describe, expect, it, vi } from 'vitest'
import type { PhoneDevice } from '../../shared/types'
import type { PhoneSetting } from '../settings'
import { createPhonePush, encryptPayload, vapidHeader } from './push'

const b64 = (s: string): Buffer => Buffer.from(s.replace(/\s/g, ''), 'base64url')

describe('encryptPayload', () => {
  it("matches RFC 8291 Appendix A's ciphertext", () => {
    const asPublic = b64(
      'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8'
    )
    const serverKey = createPrivateKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
        x: asPublic.subarray(1, 33).toString('base64url'),
        y: asPublic.subarray(33).toString('base64url')
      }
    })
    const out = encryptPayload(
      {
        p256dh:
          'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        auth: 'BTBZMqHH6r4Tts7J_aSIgg'
      },
      b64('V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24'),
      b64('DGv6ra1nlYgDCS1FRnbzlw'),
      serverKey
    )
    expect(out.toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml' +
        'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT' +
        'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'
    )
  })
})

describe('vapidHeader', () => {
  it('signs a JWT for the endpoint origin, 12 hours ahead, that verifies with the public key', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const now = new Date('2026-12-18T10:00:00Z')
    const header = vapidHeader(
      'https://web.push.apple.com/abc/def',
      privateKey,
      'https://mac.tail.ts.net',
      now
    )
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!
    const [head, claims, sig] = jwt.split('.')
    expect(JSON.parse(b64(head).toString())).toEqual({ typ: 'JWT', alg: 'ES256' })
    expect(JSON.parse(b64(claims).toString())).toEqual({
      aud: 'https://web.push.apple.com',
      exp: now.getTime() / 1000 + 12 * 3600,
      sub: 'https://mac.tail.ts.net'
    })
    const ok = verify(
      'sha256',
      Buffer.from(`${head}.${claims}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      b64(sig)
    )
    expect(ok).toBe(true)
    const jwk = publicKey.export({ format: 'jwk' })
    expect(b64(k)).toEqual(Buffer.concat([Buffer.from([4]), b64(jwk.x!), b64(jwk.y!)]))
  })
})

const ua = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' })
const sub = (endpoint: string): NonNullable<PhoneDevice['push']> => ({
  endpoint,
  keys: {
    p256dh: Buffer.concat([Buffer.from([4]), b64(ua.x!), b64(ua.y!)]).toString('base64url'),
    auth: 'BTBZMqHH6r4Tts7J_aSIgg'
  }
})
const device = (id: string, push?: PhoneDevice['push']): PhoneDevice => ({
  id,
  name: 'iPhone',
  hash: id,
  pairedAt: '2026-12-17T10:00:00.000Z',
  ...(push && { push })
})

const setup = (
  start: Partial<PhoneSetting> = {},
  status: (url: string) => number = () => 201,
  subject = (): string | undefined => 'https://mac.tail.ts.net'
): {
  push: ReturnType<typeof createPhonePush>
  setting: () => PhoneSetting
  fetchFn: ReturnType<typeof vi.fn>
} => {
  let setting: PhoneSetting = { on: true, devices: [], ...start }
  const fetchFn = vi.fn(async (url: string) => {
    const code = status(url)
    return new Response(code >= 400 ? '{"reason":"BadJwtToken"}' : null, { status: code })
  })
  const push = createPhonePush({
    setting: () => setting,
    save: (s) => void (setting = s),
    subject,
    fetch: fetchFn as unknown as typeof fetch,
    now: () => new Date('2026-12-18T10:00:00Z')
  })
  return { push, setting: () => setting, fetchFn }
}

describe('createPhonePush', () => {
  it('makes a key pair once, saves it, and gives its public key as an uncompressed point', () => {
    const { push, setting } = setup()
    const key = push.publicKey()
    expect(b64(key)).toHaveLength(65)
    expect(b64(key)[0]).toBe(4)
    const saved = setting().vapid as webcrypto.JsonWebKey
    expect(saved.d).toEqual(expect.any(String))
    expect(push.publicKey()).toBe(key)
    const pub = createPublicKey({ key: saved, format: 'jwk' }).export({ format: 'jwk' })
    expect(b64(key).subarray(1, 33)).toEqual(b64(pub.x!))
  })

  it("stores a device's subscription on that device", () => {
    const { push, setting } = setup({ devices: [device('d1'), device('d2')] })
    push.subscribe('d2', sub('https://web.push.apple.com/x'))
    expect(setting().devices).toEqual([
      device('d1'),
      device('d2', sub('https://web.push.apple.com/x'))
    ])
  })

  it('refuses a subscription that is not https or is missing its keys', () => {
    const { push, setting } = setup({ devices: [device('d1')] })
    expect(() => push.subscribe('d1', sub('http://192.168.1.2/x'))).toThrow(
      "That isn't a push subscription."
    )
    expect(() => push.subscribe('d1', { endpoint: 'https://a.b/x' })).toThrow(
      "That isn't a push subscription."
    )
    const good = sub('https://a.b/x')
    for (const keys of [
      { ...good.keys, p256dh: 'BA' },
      { ...good.keys, p256dh: `BQ${good.keys.p256dh.slice(2)}` },
      { ...good.keys, auth: 'AA' }
    ])
      expect(() => push.subscribe('d1', { ...good, keys })).toThrow(
        "That isn't a push subscription."
      )
    expect(setting().devices).toEqual([device('d1')])
  })

  it('posts to every subscribed device with a TTL of a day and aes128gcm', async () => {
    const { push, fetchFn } = setup({
      devices: [
        device('d1', sub('https://a.push/1')),
        device('d2'),
        device('d3', sub('https://b.push/3'))
      ]
    })
    await push.send('Needs you: #147', 'Dark mode toggle', { projectId: 'p1', ticketKey: '#147' })
    expect(fetchFn.mock.calls.map(([url]) => url)).toEqual(['https://a.push/1', 'https://b.push/3'])
    const init = fetchFn.mock.calls[0][1] as RequestInit
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({
      TTL: '86400',
      'Content-Encoding': 'aes128gcm',
      Authorization: expect.stringMatching(/^vapid t=.+, k=.+$/)
    })
    expect((init.body as Buffer).length).toBeGreaterThan(86)
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('cuts a long body to 1000 characters before encrypting it', async () => {
    const { push, fetchFn } = setup({ devices: [device('d1', sub('https://a.push/1'))] })
    await push.send('t', 'x'.repeat(5000))
    const payload = JSON.stringify({ title: 't', body: 'x'.repeat(1000) })
    const body = (fetchFn.mock.calls[0][1] as RequestInit).body as Uint8Array
    expect(body.length).toBe(21 + 65 + payload.length + 1 + 16)
  })

  it('drops a subscription that answers 404 or 410 and keeps the others', async () => {
    const codes: Record<string, number> = {
      'https://a.push/1': 410,
      'https://a.push/2': 404,
      'https://a.push/3': 500
    }
    const { push, setting } = setup(
      {
        devices: [
          device('d1', sub('https://a.push/1')),
          device('d2', sub('https://a.push/2')),
          device('d3', sub('https://a.push/3'))
        ]
      },
      (url) => codes[url]
    )
    await push.send('t', 'b')
    expect(setting().devices).toEqual([
      device('d1'),
      device('d2'),
      device('d3', sub('https://a.push/3'))
    ])
  })

  it('sends nothing while Phone access is off or without a Tailscale name', async () => {
    const off = setup({ on: false, devices: [device('d1', sub('https://a.push/1'))] })
    await off.push.send('t', 'b')
    expect(off.fetchFn).not.toHaveBeenCalled()
    const nameless = setup(
      { devices: [device('d1', sub('https://a.push/1'))] },
      undefined,
      () => undefined
    )
    await nameless.push.send('t', 'b')
    expect(nameless.fetchFn).not.toHaveBeenCalled()
  })

  it('never throws when a push service fails', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { push } = setup({ devices: [device('d1', sub('https://a.push/1'))] }, () => {
      throw new Error('offline')
    })
    await expect(push.send('t', 'b')).resolves.toBeUndefined()
    expect(logged).toHaveBeenCalled()
    logged.mockRestore()
  })

  it("logs a push service's refusal with its status and answer, and keeps the subscription", async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { push, setting } = setup({ devices: [device('d1', sub('https://a.push/1'))] }, () => 403)
    await push.send('t', 'b')
    expect(logged).toHaveBeenCalledWith(
      'Sandtable could not send a notification to a phone: 403 {"reason":"BadJwtToken"}'
    )
    expect(setting().devices).toEqual([device('d1', sub('https://a.push/1'))])
    logged.mockRestore()
  })
})
