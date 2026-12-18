import { useId, useState } from 'react'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Label } from './ui/label'

/** The phone's screen until it's paired: the code from the Mac's Settings, posted to `/pair`. */
export function PairPhone({ onPaired }: { onPaired: () => void }): React.JSX.Element {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const id = useId()

  const submit = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/pair', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code })
      })
      if (res.ok) return onPaired()
      setError("That code didn't work. Check it, or make a new one on your Mac.")
    } catch {
      setError("Couldn't reach your Mac. Check the connection and try again.")
    }
    setBusy(false)
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-window p-6">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
        className="flex w-full max-w-xs flex-col gap-3"
      >
        <h1 className="text-lg/6 font-medium">Pair this phone</h1>
        <p className="text-fg-2">Enter the code shown in Sandtable&apos;s Settings on your Mac.</p>
        <Label htmlFor={id} className="mt-2">
          Code
        </Label>
        <Input
          id={id}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          aria-invalid={error !== '' || undefined}
        />
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" disabled={busy || code.length !== 6}>
          Pair
        </Button>
      </form>
    </main>
  )
}
