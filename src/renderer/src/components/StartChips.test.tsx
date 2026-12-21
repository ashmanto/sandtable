import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Sparkles } from 'lucide-react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onPhone } from '../test/fixtures'
import { ChoiceChip, ReposChip } from './StartChips'

const web = vi.hoisted(() => ({ on: false }))
vi.mock('@/lib/webTransport', async (load) => ({
  ...(await load<typeof import('@/lib/webTransport')>()),
  isWeb: () => web.on
}))

afterEach(() => vi.unstubAllGlobals())

const models = [
  { value: 'default', label: 'Account default' },
  { value: 'opus', label: 'Opus', help: 'Most capable' },
  { value: 'haiku', label: 'Haiku' }
]

function Model({ onChange }: { onChange?: (v: string) => void }): React.JSX.Element {
  const [value, setValue] = useState('default')
  return (
    <ChoiceChip
      label="Model"
      icon={Sparkles}
      options={models}
      value={value}
      onChange={(v) => {
        setValue(v)
        onChange?.(v)
      }}
    />
  )
}

it('picks a choice from its menu', async () => {
  const onChange = vi.fn()
  render(<Model onChange={onChange} />)
  const chip = screen.getByRole('button', { name: 'Model: Account default' })
  expect(chip).not.toHaveClass('text-fg')
  await userEvent.click(chip)
  expect(screen.getByText('Most capable')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('menuitemradio', { name: /Opus/ }))
  expect(onChange).toHaveBeenCalledWith('opus')
  expect(screen.getByRole('button', { name: 'Model: Opus' })).toHaveClass('text-fg')
})

it('closes its menu on Escape and gives focus back to the chip', async () => {
  render(<Model />)
  await userEvent.click(screen.getByRole('button', { name: 'Model: Account default' }))
  expect(screen.getByRole('menu')).toBeInTheDocument()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Model: Account default' })).toHaveFocus()
})

it('asks for a repo with a dashed chip until one is chosen', () => {
  render(
    <ChoiceChip
      label="Repo for the worktree"
      icon={Sparkles}
      options={[{ value: 'octo/shop', label: 'octo/shop' }]}
      value=""
      need
      onChange={vi.fn()}
    />
  )
  const chip = screen.getByRole('button', { name: 'Repo for the worktree: Choose a repo' })
  expect(chip).toHaveTextContent('Choose a repo')
  expect(chip).toHaveClass('border-dashed')
})

describe('extra repos', () => {
  const all = ['octo/a', 'octo/b', 'octo/c', 'octo/d', 'octo/e', 'octo/f']
  it.each([
    [[], 'None'],
    [['octo/a'], 'a'],
    [['octo/a', 'octo/b'], 'a, b'],
    [all, '6 repos']
  ])('reads %j as %s', (value, text) => {
    render(<ReposChip options={all} value={value} onChange={vi.fn()} />)
    const chip = screen.getByRole('button', { name: /^Extra repos/ })
    expect(chip).toHaveTextContent(`Extra repos${text}`)
  })

  it('names every picked repo and keeps its menu open while picking', async () => {
    const onChange = vi.fn()
    render(<ReposChip options={all} value={['octo/a', 'octo/b', 'octo/c']} onChange={onChange} />)
    const chip = screen.getByRole('button', { name: 'Extra repos: octo/a, octo/b, octo/c' })
    await userEvent.click(chip)
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'octo/d' }))
    expect(onChange).toHaveBeenCalledWith(['octo/a', 'octo/b', 'octo/c', 'octo/d'])
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'octo/a' }))
    expect(onChange).toHaveBeenLastCalledWith(['octo/b', 'octo/c'])
  })
})

describe('on a phone', () => {
  beforeEach(() => {
    web.on = true
    onPhone()
  })
  afterEach(() => void (web.on = false))

  it('opens its choices as a sheet and gives focus back to the chip', async () => {
    const onChange = vi.fn()
    render(<Model onChange={onChange} />)
    const chip = screen.getByRole('button', { name: 'Model: Account default' })
    expect(chip).toHaveClass('h-11')
    await userEvent.click(chip)
    const sheet = screen.getByRole('dialog', { name: 'Model' })
    expect(sheet).toHaveAttribute('data-slot', 'chip-sheet')
    await userEvent.click(screen.getByRole('button', { name: /Haiku/ }))
    expect(onChange).toHaveBeenCalledWith('haiku')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Model: Haiku' })).toHaveFocus()
  })
})
