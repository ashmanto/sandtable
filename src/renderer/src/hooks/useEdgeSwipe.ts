import { useEffect, useEffectEvent } from 'react'

const EDGE = 24
const SLOP = 10
const PULL = 40

/** While `on`, calls `open` when one finger that starts within 24 px of the left edge moves 40 px right, more across than down. */
export function useEdgeSwipe(on: boolean, open: () => void): void {
  const opened = useEffectEvent(open)
  useEffect(() => {
    if (!on) return
    let start: { x: number; y: number } | null = null
    const down = (e: TouchEvent): void => {
      const t = e.touches[0]
      start = e.touches.length === 1 && t.clientX <= EDGE ? { x: t.clientX, y: t.clientY } : null
    }
    const move = (e: TouchEvent): void => {
      if (!start) return
      const dx = e.touches[0].clientX - start.x
      const dy = Math.abs(e.touches[0].clientY - start.y)
      if (Math.max(Math.abs(dx), dy) < SLOP) return
      if (dy >= dx) {
        start = null
        return
      }
      e.preventDefault()
      if (dx < PULL) return
      start = null
      opened()
    }
    document.addEventListener('touchstart', down, { passive: true })
    document.addEventListener('touchmove', move, { passive: false })
    return () => {
      document.removeEventListener('touchstart', down)
      document.removeEventListener('touchmove', move)
    }
  }, [on])
}
