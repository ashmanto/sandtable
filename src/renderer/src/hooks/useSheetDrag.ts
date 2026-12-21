import { useRef, type RefObject } from 'react'

type Sample = [time: number, y: number]

/** How far a pull of `overshoot` px moves something `dim` px tall, with growing resistance. */
export const rubber = (overshoot: number, dim: number): number =>
  (overshoot * dim * 0.55) / (dim + 0.55 * overshoot)

/** Whether a sheet dragged `dy` px down closes: past 30% of its height, or on a flick over 0.5 px/ms in the last 100 ms. */
export function dragEnd(
  dy: number,
  height: number,
  samples: Sample[],
  now: number
): 'close' | 'back' {
  const recent = samples.filter(([t]) => t >= now - 100)
  const [t0, y0] = recent[0] ?? [now, 0]
  const [t1, y1] = recent.at(-1) ?? [now, 0]
  const speed = t1 > t0 ? (y1 - y0) / (t1 - t0) : 0
  return dy > 0 && (dy > height * 0.3 || speed > 0.5) ? 'close' : 'back'
}

/** A sheet's ref and the pointer handlers for its grab handle: the sheet follows the finger down, resists going up, and closes or springs back on release. */
export function useSheetDrag<T extends HTMLElement>(
  onClose: () => void
): { sheet: RefObject<T | null>; handle: React.HTMLAttributes<HTMLElement> } {
  const sheet = useRef<T>(null)
  const drag = useRef<{ id: number; y0: number; dy: number; h: number; samples: Sample[] }>(null)
  const end = (e: React.PointerEvent): void => {
    const d = drag.current
    const el = sheet.current
    if (!d || !el || e.pointerId !== d.id) return
    drag.current = null
    if (dragEnd(d.dy, d.h, [...d.samples, [e.timeStamp, e.clientY]], e.timeStamp) === 'close') {
      onClose()
      return
    }
    el.style.transition = 'transform 250ms var(--ease-drawer)'
    el.style.transform = ''
    // The inline transition would otherwise override the chip sheet's push-back transition.
    el.addEventListener('transitionend', () => (el.style.transition = ''), { once: true })
  }
  const handle: React.HTMLAttributes<HTMLElement> = {
    onPointerDown: (e) => {
      const el = sheet.current
      if (!el || drag.current) return
      if ('setPointerCapture' in e.currentTarget) e.currentTarget.setPointerCapture(e.pointerId)
      el.style.transition = 'none'
      drag.current = {
        id: e.pointerId,
        y0: e.clientY,
        dy: 0,
        h: el.offsetHeight,
        samples: [[e.timeStamp, e.clientY]]
      }
    },
    onPointerMove: (e) => {
      const d = drag.current
      if (!d || !sheet.current || e.pointerId !== d.id) return
      const raw = e.clientY - d.y0
      d.dy = raw >= 0 ? raw : -rubber(-raw, d.h)
      sheet.current.style.transform = `translateY(${d.dy}px)`
      d.samples = [...d.samples.slice(-4), [e.timeStamp, e.clientY]]
    },
    onPointerUp: end,
    onPointerCancel: end
  }
  return { sheet, handle }
}
