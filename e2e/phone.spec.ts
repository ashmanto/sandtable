import { _electron as electron, expect, test } from '@playwright/test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const temps: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}
test.afterAll(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

function fakeTools(serveLog: string): string {
  const dir = tempDir('sandtable-tools-')
  const status = {
    BackendState: 'Running',
    Self: { DNSName: 'mac.e2e-tailnet.ts.net.' },
    CertDomains: ['mac.e2e-tailnet.ts.net']
  }
  const answers = {
    tmux: '',
    git: '',
    claude: '{"loggedIn":true}',
    gh: JSON.stringify({
      hosts: { 'github.com': [{ state: 'success', active: true, scopes: 'repo, project' }] }
    }),
    linear: 'lin_api_e2e',
    acli: ''
  }
  for (const [tool, out] of Object.entries(answers))
    writeFileSync(join(dir, tool), `#!/bin/sh\nprintf '%s' '${out}'\n`, { mode: 0o755 })
  writeFileSync(
    join(dir, 'tailscale'),
    `#!/bin/sh\nif [ "$1" = status ]; then printf '%s' '${JSON.stringify(status)}'; else echo "$@" >> '${serveLog}'; fi\n`,
    { mode: 0o755 }
  )
  return dir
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

test('pairs a phone through the published address and shows the board with its column bar and drawer', async () => {
  const serveLog = join(tempDir('sandtable-serve-'), 'serve.log')
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${seedProject()}`],
    colorScheme: null,
    env: Object.fromEntries(
      Object.entries({
        ...process.env,
        SANDTABLE_E2E: '1',
        SANDTABLE_TOOLS_PATH: fakeTools(serveLog),
        GH_CONFIG_DIR: tempDir('sandtable-gh-'),
        GH_TOKEN: undefined,
        GITHUB_TOKEN: undefined
      }).filter(([, v]) => v !== undefined)
    ) as Record<string, string>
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

    const columns = phone.getByRole('group', { name: 'Columns' })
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
