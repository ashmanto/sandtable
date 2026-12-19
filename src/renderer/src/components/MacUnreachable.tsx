import { useEffect, useRef, useState } from 'react'
import { Button } from './ui/button'

const RETRY_MS = 5000

/** The phone's screen when the Mac doesn't answer: it checks again every 5 seconds and on return. */
export function MacUnreachable({
  reaches,
  onReached
}: {
  reaches: () => Promise<boolean>
  onReached: () => void
}): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const checking = useRef(false)

  const check = async (): Promise<void> => {
    if (checking.current) return
    checking.current = true
    setBusy(true)
    if (await reaches()) return onReached()
    checking.current = false
    setBusy(false)
  }

  useEffect(() => {
    const timer = setInterval(() => void check(), RETRY_MS)
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void check()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  })

  return (
    <main className="flex min-h-dvh items-center justify-center bg-window p-6">
      <div className="flex w-full max-w-xs flex-col gap-3">
        <h1 className="text-lg/6 font-medium">Can&apos;t reach your Mac</h1>
        <p className="text-fg-2">Check that it&apos;s awake and on Tailscale.</p>
        <Button size="lg" disabled={busy} onClick={() => void check()}>
          Try again
        </Button>
      </div>
    </main>
  )
}
