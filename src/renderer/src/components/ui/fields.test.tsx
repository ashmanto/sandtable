import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { Input } from './input'
import { Textarea } from './textarea'

const sources = import.meta.glob<string>(['../**/*.tsx', '!../**/*.test.tsx'], {
  query: '?raw',
  import: 'default',
  eager: true
})

it('turns autofill off in a field unless it asks for one', () => {
  render(
    <>
      <Input aria-label="Name" />
      <Textarea aria-label="Notes" />
      <Input aria-label="Code" autoComplete="one-time-code" />
    </>
  )
  expect(screen.getByLabelText('Name')).toHaveAttribute('autocomplete', 'off')
  expect(screen.getByLabelText('Notes')).toHaveAttribute('autocomplete', 'off')
  expect(screen.getByLabelText('Code')).toHaveAttribute('autocomplete', 'one-time-code')
})

it('turns autofill off in every plain text field', () => {
  const fields = Object.entries(sources).flatMap(([file, source]) =>
    [...source.matchAll(/<(?:input|textarea)\s[\s\S]*?\/>/g)].map(([tag]) => `${file}: ${tag}`)
  )
  expect(fields.length).toBeGreaterThan(5)
  expect(fields.filter((f) => !f.includes('type="radio"') && !f.includes('autoComplete='))).toEqual(
    []
  )
})
