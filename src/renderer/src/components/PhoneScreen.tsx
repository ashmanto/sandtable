/** The phone's full-screen layout: a centered column up to 320 px wide. */
export function PhoneScreen({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-window p-6">
      <div className="flex w-full max-w-xs flex-col gap-3">{children}</div>
    </main>
  )
}
