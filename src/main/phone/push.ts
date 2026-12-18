import {
  createCipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  type KeyObject
} from 'crypto'
import type { LastView, WebPushSubscription } from '../../shared/types'
import type { PhoneSetting } from '../settings'

const P256 = { kty: 'EC', crv: 'P-256' } as const

const point = (key: KeyObject): Buffer => {
  const { x, y } = key.export({ format: 'jwk' })
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(x!, 'base64url'),
    Buffer.from(y!, 'base64url')
  ])
}

const fromPoint = (raw: Buffer): KeyObject =>
  createPublicKey({
    format: 'jwk',
    key: {
      ...P256,
      x: raw.subarray(1, 33).toString('base64url'),
      y: raw.subarray(33).toString('base64url')
    }
  })

const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, length: number): Buffer =>
  Buffer.from(hkdfSync('sha256', ikm, salt, info, length))

/** `payload` encrypted for a subscription's keys as RFC 8291 `aes128gcm`, in one record. */
export function encryptPayload(
  sub: { p256dh: string; auth: string },
  payload: Buffer,
  salt: Buffer = randomBytes(16),
  serverKeys: KeyObject = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey
): Buffer {
  const uaPublic = Buffer.from(sub.p256dh, 'base64url')
  const asPublic = point(serverKeys)
  const secret = diffieHellman({ privateKey: serverKeys, publicKey: fromPoint(uaPublic) })
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic])
  const ikm = hkdf(Buffer.from(sub.auth, 'base64url'), secret, keyInfo, 32)
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16)
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12)
  const cipher = createCipheriv('aes-128-gcm', cek, nonce)
  const header = Buffer.alloc(21)
  header.writeUInt32BE(4096, 16)
  header[20] = asPublic.length
  salt.copy(header)
  return Buffer.concat([
    header,
    asPublic,
    cipher.update(Buffer.concat([payload, Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag()
  ])
}

const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')

/** The VAPID `Authorization` header for `endpoint`: an ES256 JWT that lasts 12 hours, and the public key. */
export function vapidHeader(endpoint: string, keys: KeyObject, subject: string, now: Date): string {
  const claims = {
    aud: new URL(endpoint).origin,
    exp: Math.floor(now.getTime() / 1000) + 12 * 3600,
    sub: subject
  }
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part(claims)}`
  const sig = sign('sha256', Buffer.from(unsigned), { key: keys, dsaEncoding: 'ieee-p1363' })
  return `vapid t=${unsigned}.${sig.toString('base64url')}, k=${point(keys).toString('base64url')}`
}

const bytes = (value: unknown): Buffer =>
  Buffer.from(typeof value === 'string' ? value : '', 'base64url')

/** Whether `sub` is a Web Push subscription with an `https:` endpoint, a P-256 point, and a 16-byte secret. */
export const isSubscription = (sub: unknown): sub is WebPushSubscription => {
  const s = sub as Partial<WebPushSubscription> | undefined
  const p256dh = bytes(s?.keys?.p256dh)
  try {
    return (
      new URL(s?.endpoint ?? '').protocol === 'https:' &&
      p256dh.length === 65 &&
      p256dh[0] === 4 &&
      bytes(s?.keys?.auth).length === 16
    )
  } catch {
    return false
  }
}

/** Web Push to the paired devices that subscribed, signed with the phone setting's VAPID key. */
export function createPhonePush(deps: {
  setting(): PhoneSetting
  save(setting: PhoneSetting): void
  /** `https://<tailscale host>`, or undefined while Sandtable doesn't know it. */
  subject(): string | undefined
  fetch: typeof fetch
  now?: () => Date
}): {
  /** The VAPID public key as an uncompressed point in base64url, made and saved on first use. */
  publicKey(): string
  /** Stores `sub` on device `deviceId`; refuses anything but an `https:` subscription. */
  subscribe(deviceId: string, sub: unknown): void
  send(title: string, body: string, view?: LastView): Promise<void>
} {
  const key = (): KeyObject => {
    let { vapid } = deps.setting()
    if (!vapid) {
      vapid = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
        format: 'jwk'
      })
      deps.save({ ...deps.setting(), vapid })
    }
    return createPrivateKey({ format: 'jwk', key: vapid })
  }
  const setPush = (id: string, push?: WebPushSubscription, only?: string): void => {
    const s = deps.setting()
    const devices = s.devices.map((d) => {
      if (d.id !== id || (only && d.push?.endpoint !== only)) return d
      const { push: _, ...rest } = d
      return push ? { ...rest, push } : rest
    })
    deps.save({ ...s, devices })
  }

  return {
    publicKey: () => point(key()).toString('base64url'),
    subscribe: (deviceId, sub) => {
      if (!isSubscription(sub)) throw new Error("That isn't a push subscription.")
      setPush(deviceId, {
        endpoint: sub.endpoint,
        keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }
      })
    },
    send: async (title, body, view) => {
      const subject = deps.subject()
      const { on, devices } = deps.setting()
      if (!on || !subject) return
      const short = Array.from(body).slice(0, 1000).join('')
      const payload = Buffer.from(JSON.stringify({ title, body: short, view }))
      const now = (deps.now ?? (() => new Date()))()
      await Promise.all(
        devices.map(async ({ id, push }) => {
          if (!push) return
          try {
            const res = await deps.fetch(push.endpoint, {
              method: 'POST',
              headers: {
                TTL: '86400',
                'Content-Encoding': 'aes128gcm',
                'Content-Type': 'application/octet-stream',
                Authorization: vapidHeader(push.endpoint, key(), subject, now)
              },
              body: new Uint8Array(encryptPayload(push.keys, payload)),
              signal: AbortSignal.timeout(10_000)
            })
            if (res.status === 404 || res.status === 410) setPush(id, undefined, push.endpoint)
            else if (!res.ok)
              console.error(
                `Sandtable could not send a notification to a phone: ${res.status} ${await res.text()}`
              )
          } catch (err) {
            console.error('Sandtable could not send a notification to a phone', err)
          }
        })
      )
    }
  }
}
