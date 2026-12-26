import { useEffect, useState } from 'react'

type Area = { top: number; height: number; below: number; keyboard: boolean }

/** The part of the page a phone's keyboard and zoom leave in view, live while `on`: its top, its height, the height hidden below it, and whether a keyboard hides that. */
export function useVisibleArea(on: boolean): Area | undefined {
  const [area, setArea] = useState<Area>()
  useEffect(() => {
    const vv = window.visualViewport
    if (!on || !vv) return
    const update = (): void => {
      const next = {
        top: vv.offsetTop,
        height: vv.height,
        below: Math.max(0, innerHeight - vv.height - vv.offsetTop),
        keyboard: Math.abs(vv.scale - 1) < 0.01 && innerHeight - vv.height > 1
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
    update()
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
    }
  }, [on])
  return on ? area : undefined
}
