import { useEffect, useState } from 'react'
import { clock, shortTime } from '../../../shared/time'
import type { SandtableApi } from '../../../shared/api'
import type { PhoneDevice, PhoneStatus, WebPushSubscription } from '../../../shared/types'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useRun } from '@/hooks/useRun'
import { cn, textLink } from '@/lib/utils'
import { isWeb } from '@/lib/webTransport'
import { card, Row } from './SettingRow'
import { CommandBox } from './SetupGuide'
import { Problem, Spinner } from './StepFlow'

type Device = Omit<PhoneDevice, 'hash' | 'push'>
type Code = { code: string; expiresAt: string; known: string[] }

function TailscaleFix({
  tailscale: t,
  serveError
}: Pick<PhoneStatus, 'tailscale' | 'serveError'>): React.ReactNode {
  if (!t.installed)
    return (
      <>
        <p className="text-fg-2">Install Tailscale on your Mac and on your phone.</p>
        <CommandBox command="brew install --cask tailscale" />
      </>
    )
  if (t.error) return <Problem title={t.error} />
  if (!t.signedIn)
    return (
      <p className="text-fg-2">
        {t.state === 'Stopped'
          ? 'Open Tailscale and connect.'
          : t.state === 'NeedsMachineAuth'
            ? 'Approve this Mac in the Tailscale admin console, under Machines.'
            : 'Open Tailscale and sign in.'}
      </p>
    )
  if (!t.https)
    return (
      <p className="text-fg-2">
        Turn on MagicDNS and HTTPS Certificates in the{' '}
        <a
          href="https://login.tailscale.com/admin/dns"
          target="_blank"
          rel="noreferrer"
          className={textLink}
        >
          Tailscale admin console
        </a>
        , under DNS.
      </p>
    )
  if (serveError) return <Problem title={serveError} />
  return <p className="text-fg-2">Tailscale is ready. Click Check again to publish the address.</p>
}

const standalone = (): boolean => (navigator as { standalone?: boolean }).standalone === true

const fromBase64url = (key: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

const pushHere = async (): Promise<PushManager> => {
  await navigator.serviceWorker.register('/sw.js')
  return (await navigator.serviceWorker.ready).pushManager
}

async function subscribeHere(phone: SandtableApi['phone']): Promise<void> {
  if (!('PushManager' in window && 'Notification' in window))
    throw new Error('Notifications need iOS 16.4 or later.')
  if ((await Notification.requestPermission()) !== 'granted')
    throw new Error('Allow notifications for Sandtable in Settings > Notifications on this phone.')
  const push = await pushHere()
  const sub = await push.subscribe({
    userVisibleOnly: true,
    applicationServerKey: fromBase64url(await phone.pushKey())
  })
  try {
    await phone.subscribe(sub.toJSON() as WebPushSubscription)
  } catch (err) {
    await sub.unsubscribe()
    throw err
  }
}

/** Settings' Phone access: the switch, Tailscale setup, pairing, and paired phones; in a browser, notifications and the paired phones. */
export function PhoneAccess(): React.JSX.Element {
  const api = window.sandtable.phone
  const web = isWeb()
  const [status, setStatus] = useState<PhoneStatus | null>(null)
  const [devices, setDevices] = useState<Device[]>([])
  const [code, setCode] = useState<Code | null>(null)
  const [notifying, setNotifying] = useState(false)
  const { error, pending, busy, run } = useRun()
  const notifyHere = (on: boolean): Promise<boolean> =>
    run(async () => {
      if (on) await subscribeHere(api)
      else {
        const push = await pushHere()
        await (await push.getSubscription())?.unsubscribe()
      }
      setNotifying(on)
    })

  useEffect(() => {
    void run(async () => setDevices(await api.devices()))
    if (!web) void run(async () => setStatus(await api.status()))
    else if (standalone() && globalThis.Notification?.permission === 'granted')
      void run(async () => {
        const push = await pushHere()
        const sub = await push.getSubscription()
        if (!sub) return
        setNotifying(true)
        await api.subscribe(sub.toJSON() as WebPushSubscription)
      })
  }, [api, web, run])

  useEffect(() => {
    if (!code) return
    const poll = setInterval(
      () =>
        void api.devices().then(
          (list) => {
            setDevices(list)
            if (list.some((d) => !code.known.includes(d.id))) setCode(null)
          },
          () => {}
        ),
      3000
    )
    const expire = setTimeout(() => setCode(null), Date.parse(code.expiresAt) - Date.now())
    return () => {
      clearInterval(poll)
      clearTimeout(expire)
    }
  }, [api, code])

  const turn = (on: boolean): Promise<boolean> =>
    run(async () => {
      setStatus((s) => s && { ...s, on })
      if (!on) setCode(null)
      try {
        await api.setOn(on)
      } finally {
        setStatus(await api.status())
      }
    })
  const checkAgain = (): Promise<boolean> =>
    run(async () => {
      await api.setOn(true)
      setStatus(await api.status())
    }, 'check')
  const pair = (): Promise<boolean> =>
    run(async () => setCode({ ...(await api.newCode()), known: devices.map((d) => d.id) }))
  const remove = (id: string): Promise<boolean> =>
    run(async () => {
      await api.removeDevice(id)
      setDevices(await api.devices())
    })

  return (
    <>
      {status && (
        <Row
          id="phone-access"
          label="Use Sandtable from your phone"
          help="Reach this Mac's Sandtable from anywhere through Tailscale. Only phones you pair can use it. Anything else you serve on this Mac's Tailscale name can receive their sign-in."
        >
          <Switch
            id="phone-access"
            aria-describedby="phone-access-help"
            checked={status.on}
            disabled={pending}
            onCheckedChange={(on) => void turn(on)}
          />
        </Row>
      )}
      {status && !status.on && status.serveError && <Problem title={status.serveError} />}
      {status?.on &&
        (status.address ? (
          <div className={cn(card, 'flex-col items-stretch gap-3')}>
            <p className="text-fg-2">
              Open this address on your phone, with Tailscale signed in to the same account.
            </p>
            <CommandBox command={status.address} />
            {code ? (
              <p role="status" className="flex items-baseline gap-3">
                <span className="font-mono text-lg tracking-widest tabular-nums">{code.code}</span>
                <span className="text-xs text-fg-2">Expires at {clock(code.expiresAt)}</span>
              </p>
            ) : (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                disabled={pending}
                onClick={() => void pair()}
              >
                Pair a phone
              </Button>
            )}
          </div>
        ) : (
          <div className={cn(card, 'flex-col items-stretch gap-3')}>
            <TailscaleFix {...status} />
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              disabled={pending}
              onClick={() => void checkAgain()}
            >
              {busy === 'check' ? (
                <>
                  <Spinner />
                  Checking…
                </>
              ) : (
                'Check again'
              )}
            </Button>
          </div>
        ))}
      {web && (
        <Row
          id="phone-notifications"
          label="Notifications"
          help={
            standalone()
              ? "Get the Mac's notifications on this phone"
              : 'Add Sandtable to your Home Screen first'
          }
        >
          {standalone() && (
            <Switch
              id="phone-notifications"
              aria-describedby="phone-notifications-help"
              checked={notifying}
              disabled={pending}
              onCheckedChange={(on) => void notifyHere(on)}
            />
          )}
        </Row>
      )}
      {devices.map((d) => (
        <div key={d.id} role="group" aria-label={d.name} className={card}>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate">{d.name}</span>
            <span className="text-xs text-fg-2">
              {d.lastSeen
                ? `Last seen ${shortTime(d.lastSeen)}`
                : `Paired ${shortTime(d.pairedAt)}`}
            </span>
          </span>
          <Button
            variant="outline"
            size="sm"
            aria-label={`Remove ${d.name}`}
            disabled={pending}
            onClick={() => void remove(d.id)}
          >
            Remove
          </Button>
        </div>
      ))}
      {error && <Problem title={error} />}
    </>
  )
}
