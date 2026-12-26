import { useEffect, useState } from 'react'
import { loadSaved, saveSaved } from '@/lib/utils'

type Area = { top: number; height: number; below: number; keyboard: boolean }

const KEYBOARD = 150
const KEYBOARD_BAR = 44
const BLUR_MS = 250
const full = new Map<number, number>()
let firstWidth: number | undefined
let rotated = false

const typing = (): boolean =>
  !!document.activeElement?.matches('input, textarea, [contenteditable="true"]')

/** The visible height above the keyboard. */
function visibleHeight(vv: VisualViewport): { height: number; keyboard: boolean } {
  firstWidth ??= innerWidth
  rotated ||= innerWidth !== firstWidth
  // A home-screen app on iOS shrinks innerHeight with the keyboard, so compare with the tallest page.
  const page = Math.max(full.get(innerWidth) ?? 0, innerHeight)
  full.set(innerWidth, page)
  if (Math.abs(vv.scale - 1) >= 0.01) return { height: vv.height, keyboard: false }
  const drop = page - vv.height
  const shrinks = innerHeight < page && Math.abs(innerHeight - vv.height) < 1
  if (!typing() || !shrinks) return { height: vv.height, keyboard: innerHeight - vv.height > 1 }
  const key = `keyboard-top:${innerWidth}`
  if (!rotated && drop > KEYBOARD) saveSaved(key, vv.height)
  // After a rotation, iOS reports only the bar above the keyboard until the app is relaunched.
  const known =
    rotated && drop >= KEYBOARD_BAR
      ? loadSaved<number>(key, vv.height, (v) => (typeof v === 'number' ? v : null))
      : vv.height
  return { height: Math.min(vv.height, known), keyboard: true }
}

/** The part of the page a phone's keyboard and zoom leave in view, live while `on`: its top, its height, the height hidden below it, and whether a keyboard hides that. */
export function useVisibleArea(on: boolean): Area | undefined {
  const [area, setArea] = useState<Area>()
  useEffect(() => {
    const vv = window.visualViewport
    if (!on || !vv) return
    const update = (): void => {
      const { height, keyboard } = visibleHeight(vv)
      if (keyboard && scrollY) scrollTo(0, 0)
      const next = {
        top: vv.offsetTop,
        height,
        below: Math.max(0, innerHeight - height - vv.offsetTop),
        keyboard
      }
      setArea((was) =>
        was &&
        was.top === next.top &&
        was.height === next.height &&
        was.below === next.below &&
        was.keyboard === next.keyboard
          ? was
          : next
      )
    }
    // Moving the page at once would take a tapped button from under the finger.
    let left: ReturnType<typeof setTimeout>
    const blurred = (): void => {
      clearTimeout(left)
      left = setTimeout(update, BLUR_MS)
    }
    update()
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    window.addEventListener('scroll', update)
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', blurred)
    return () => {
      clearTimeout(left)
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
      window.removeEventListener('scroll', update)
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', blurred)
    }
  }, [on])
  return on ? area : undefined
}
