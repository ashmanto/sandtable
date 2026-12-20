import { useLayoutEffect, useRef, useState } from 'react'

/** How many of `steps` folds the header in `ref` needs to fit its content: one more while it overflows, one fewer each time it widens back to the width that step needed. */
export function useHeaderFolds(ref: React.RefObject<HTMLElement | null>, steps: number): number {
  const [folds, setFolds] = useState(0)
  const needs = useRef<number[]>([])
  const observer = useRef<ResizeObserver>(null)
  const fold = (el: HTMLElement, f: number): number => {
    if (f >= steps || el.scrollWidth <= el.clientWidth) return f
    needs.current[f] = el.scrollWidth
    return f + 1
  }
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    observer.current = new ResizeObserver(() =>
      setFolds((f) => {
        if (el.scrollWidth > el.clientWidth) return fold(el, f)
        while (f > 0 && el.clientWidth >= needs.current[f - 1]) f--
        return f
      })
    )
    observer.current.observe(el)
    return () => observer.current?.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- steps is fixed per header
  }, [ref])
  // eslint-disable-next-line react-hooks/exhaustive-deps -- every render, as new controls can overflow; it stops at steps
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    for (const child of el.children) observer.current?.observe(child)
    const next = fold(el, folds)
    if (next !== folds) setFolds(next)
  })
  return folds
}
