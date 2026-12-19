import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tempDirs, testEnv, writeTools } from './setup'

const temps = tempDirs()
const tempDir = temps.make
test.afterAll(temps.clean)

function fakeTools(serveLog: string): string {
  const status = {
    BackendState: 'Running',
    Self: { DNSName: 'mac.e2e-tailnet.ts.net.' },
    CertDomains: ['mac.e2e-tailnet.ts.net']
  }
  return writeTools(tempDir('sandtable-tools-'), {
    tailscale: `#!/bin/sh\nif [ "$1" = status ]; then printf '%s' '${JSON.stringify(status)}'; else echo "$@" >> '${serveLog}'; fi\n`
  })
}

function seedProject(): string {
  const userData = tempDir('sandtable-e2e-')
  const project = { id: 'p1', name: 'App', repos: [{ github: 'octo/app', path: tmpdir() }] }
  writeFileSync(
    join(userData, 'sandtable.json'),
    JSON.stringify({ projects: [project], sessions: [] })
  )
  writeFileSync(
    join(userData, 'sync-cache.json'),
    JSON.stringify({ p1: { tickets: [], syncedAt: '2026-10-25T12:00:00Z' } })
  )
  writeFileSync(
    join(userData, 'settings.json'),
    JSON.stringify({ phone: { on: true, devices: [] } })
  )
  return userData
}

async function launchPaired(): Promise<{ app: ElectronApplication; phone: Page }> {
  const serveLog = join(tempDir('sandtable-serve-'), 'serve.log')
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${seedProject()}`],
    colorScheme: null,
    env: testEnv(fakeTools(serveLog), {
      GH_CONFIG_DIR: tempDir('sandtable-gh-'),
      GH_TOKEN: undefined,
      GITHUB_TOKEN: undefined
    })
  })
  try {
    const desk = await app.firstWindow()
    await expect
      .poll(() => existsSync(serveLog) && readFileSync(serveLog, 'utf8'))
      .toMatch(/^serve --bg --https=8443 http:\/\/127\.0\.0\.1:\d+$/m)
    const port = /http:\/\/127\.0\.0\.1:(\d+)/.exec(readFileSync(serveLog, 'utf8'))![1]

    await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()!.getMenuItemById('settings')!.click()
    )
    await expect(desk.getByText('https://mac.e2e-tailnet.ts.net:8443')).toBeVisible()
    await desk.getByRole('button', { name: 'Pair a phone' }).click()
    const code = (
      await desk.getByRole('status').filter({ hasText: 'Expires at' }).innerText()
    ).match(/\d{6}/)![0]

    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow }, url) => {
      void new BrowserWindow({ width: 390, height: 844, show: false }).loadURL(url)
    }, `http://127.0.0.1:${port}`)
    const phone = await opened
    await expect(
      phone.getByText("Enter the code shown in Sandtable's Settings on your Mac.")
    ).toBeVisible()
    await phone.getByLabel('Code').fill(code)
    await phone.getByRole('button', { name: 'Pair' }).click()
    return { app, phone }
  } catch (e) {
    await app.close()
    throw e
  }
}

test('pairs a phone through the published address and shows the board with its column bar and drawer', async () => {
  const { app, phone } = await launchPaired()
  try {
    const columns = phone.getByRole('group', { name: 'Pages' })
    await expect(columns).toBeVisible()
    await expect(columns.getByRole('button', { name: /In progress/ })).toHaveAttribute(
      'aria-current',
      'true'
    )
    await phone.getByRole('button', { name: 'Show sidebar' }).click()
    await expect(phone.getByRole('dialog', { name: 'Sidebar' })).toBeVisible()
    await expect(
      phone
        .getByRole('dialog', { name: 'Sidebar' })
        .getByRole('button', { name: 'App', exact: true })
    ).toBeVisible()
  } finally {
    await app.close()
  }
})

test('opens Edit project on a phone and reaches Save on the Review step', async () => {
  const { app, phone } = await launchPaired()
  try {
    await phone.getByRole('button', { name: 'Show sidebar' }).click()
    await phone
      .getByRole('dialog', { name: 'Sidebar' })
      .getByRole('button', { name: 'More for App' })
      .press('Enter')
    await phone.getByRole('menuitem', { name: 'Edit project' }).click()
    await phone
      .getByRole('list', { name: 'Steps' })
      .getByRole('button', { name: /^4\s*Review/ })
      .click()
    await expect(phone.getByRole('button', { name: 'Save' })).toBeInViewport()
  } finally {
    await app.close()
  }
})

test("keeps Sandtable's files on the phone", async () => {
  const { app, phone } = await launchPaired()
  try {
    await expect(phone.getByRole('group', { name: 'Pages' })).toBeVisible()
    await phone.evaluate(() => navigator.serviceWorker.ready)
    await expect
      .poll(() =>
        phone.evaluate(async () => {
          const name = (await caches.keys()).find((k) => k.startsWith('shell-'))
          if (!name) return null
          const cache = await caches.open(name)
          const script = document.querySelector<HTMLScriptElement>('script[src]')!.src
          return [await cache.match('/index.html'), await cache.match(script)].map(Boolean)
        })
      )
      .toEqual([true, true])
  } finally {
    await app.close()
  }
})
