import { useEffect, useLayoutEffect, useRef, useState } from 'react'

/** How many of `steps` folds the header in `ref` needs to fit its content: one more before paint while it overflows, one fewer each time it widens back to the width that step needed. */
export function useHeaderFolds(ref: React.RefObject<HTMLElement | null>, steps: number): number {
  const [folds, setFolds] = useState(0)
  const needs = useRef<number[]>([])
  // eslint-disable-next-line react-hooks/exhaustive-deps -- every render, as new controls can overflow; it stops at steps
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || folds >= steps || el.scrollWidth <= el.clientWidth) return
    needs.current[folds] = el.scrollWidth
    setFolds(folds + 1)
  })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(() =>
      setFolds((f) => {
        while (f > 0 && el.clientWidth >= needs.current[f - 1]) f--
        return f
      })
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return folds
}
