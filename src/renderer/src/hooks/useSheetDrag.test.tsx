import { expect, it } from 'vitest'
import { dragEnd, rubber } from './useSheetDrag'

it('springs back from a slow short drag', () => {
  expect(
    dragEnd(
      48,
      600,
      [
        [0, 0],
        [400, 40],
        [500, 48]
      ],
      500
    )
  ).toBe('back')
})

it('closes past 30% of the height', () => {
  expect(
    dragEnd(
      200,
      600,
      [
        [0, 0],
        [2000, 200]
      ],
      2000
    )
  ).toBe('close')
})

it('closes on a flick', () => {
  expect(
    dragEnd(
      80,
      600,
      [
        [0, 0],
        [60, 80]
      ],
      60
    )
  ).toBe('close')
})

it('springs back when the finger rests before letting go', () => {
  expect(
    dragEnd(
      80,
      600,
      [
        [0, 0],
        [60, 80],
        [300, 80]
      ],
      300
    )
  ).toBe('back')
})

it('never closes on an upward drag', () => {
  expect(
    dragEnd(
      -300,
      600,
      [
        [0, 0],
        [60, -300]
      ],
      60
    )
  ).toBe('back')
  expect(
    dragEnd(
      -10,
      600,
      [
        [0, 50],
        [20, -10]
      ],
      20
    )
  ).toBe('back')
})

it('resists more the further it is pulled', () => {
  expect(rubber(0, 600)).toBe(0)
  expect(rubber(100, 600)).toBeLessThan(100)
  expect(rubber(10000, 600)).toBeLessThan(600)
})
