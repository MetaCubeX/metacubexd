import type { ChildProcess } from 'node:child_process'
import type { Browser, BrowserContext, Page } from 'playwright'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { applyPatch, openDocument } from '@metacubexd/config-editor'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  mockConfig,
  mockProxies,
  mockVersion,
} from '../composables/useMockData'

// Real production UI, synthetic Control/Clash API fixtures; no live credentials,
// subscription data or connections to a user's Kernel are used by these tests.
const base = process.env.DNS_TEST_BASE || 'http://127.0.0.1:4208'
const original = `mixed-port: 7890
rules: ['MATCH,DIRECT']
dns:
  enable: true
  enhanced-mode: redir-host
  nameserver: [1.1.1.1, 8.8.8.8]
  nameserver-policy:
    +.internal.example: 192.0.2.53
  fallback-filter:
    geoip: true
`
let server: ChildProcess | undefined
let browser: Browser

beforeAll(async () => {
  if (!process.env.DNS_TEST_BASE) {
    const entry = resolve('.output/server/index.mjs')
    if (!existsSync(entry))
      throw new Error('Build the UI first: pnpm --filter @metacubexd/ui build')
    server = spawn(process.execPath, [entry], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: '4208' },
      stdio: 'ignore',
    })
  }
  const deadline = Date.now() + 30000
  let listening = false
  while (Date.now() < deadline) {
    try {
      if ((await fetch(base)).ok) {
        listening = true
        break
      }
    } catch {}
    await new Promise((done) => setTimeout(done, 100))
  }
  if (!listening) throw new Error('DNS test server did not start')
  browser = await chromium.launch({ headless: true })
})
afterAll(async () => {
  await browser?.close()
  if (server) {
    const exited = new Promise<void>((done) =>
      server!.once('exit', () => done()),
    )
    server.kill('SIGTERM')
    await exited
  }
})

async function openPanel(managed: boolean, width = 1280) {
  const context: BrowserContext = await browser.newContext({
    viewport: { width, height: 1000 },
    locale: 'en-US',
  })
  await context.addInitScript(() => {
    localStorage.setItem('selectedEndpoint', 'dns-test')
    localStorage.setItem(
      'endpointList',
      JSON.stringify([
        { id: 'dns-test', url: 'https://mihomo.example.test', secret: '' },
      ]),
    )
    localStorage.setItem('curTheme', 'dark')
  })
  let yaml = original
  let writes = 0
  let rejectApply = false
  const page = await context.newPage()
  await page.route('https://mihomo.example.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (route.request().method() === 'PATCH')
      throw new Error('DNS must not use PATCH /configs')
    const value =
      path === '/version'
        ? mockVersion
        : path === '/configs'
          ? mockConfig
          : path === '/proxies'
            ? { proxies: mockProxies }
            : {}
    await route.fulfill({ json: value })
  })
  await page.routeWebSocket('wss://mihomo.example.test/**', () => {})
  const snapshot = (content = yaml) => ({
    profile: {
      id: 'example',
      name: 'Example Profile',
      type: 'remote',
      active: true,
    },
    active: true,
    editableYaml: content,
    composedYaml: content,
    revision: openDocument(content).revision,
    schemaVersion: 'test',
    composition: [],
    diagnostics: [],
    conflicts: [],
  })
  await page.route('**/api/control/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(
      '/api/control/',
      '',
    )
    if (path === 'info')
      return route.fulfill({
        json: {
          hasAgent: managed,
          features: managed ? ['visual-config-editor', 'runtime-config'] : [],
        },
      })
    if (path === 'profiles')
      return route.fulfill({
        json: [
          {
            id: 'example',
            name: 'Example Profile',
            active: true,
            type: 'remote',
          },
        ],
      })
    if (path === 'config/runtime')
      return route.fulfill({
        body: `${yaml}secret: do-not-display\n`,
        contentType: 'text/yaml',
      })
    if (path === 'profiles/example/editor/preview') {
      const result = applyPatch(yaml, route.request().postDataJSON().patch)
      return route.fulfill({
        json: {
          ...snapshot(result.document.yaml),
          conflicts: result.conflicts,
        },
      })
    }
    if (path === 'profiles/example/editor') {
      if (route.request().method() === 'PUT') {
        ++writes
        if (rejectApply)
          return route.fulfill({
            status: 422,
            json: { statusMessage: 'kernel validation failed' },
          })
        yaml = applyPatch(yaml, route.request().postDataJSON().patch).document
          .yaml
        return route.fulfill({
          json: { activeId: 'example', kernel: { status: 'running' } },
        })
      }
      return route.fulfill({ json: snapshot() })
    }
    return route.fulfill({ status: 404, json: {} })
  })
  await page.goto(`${base}/#/config`)
  if (width < 640)
    await page.getByRole('button', { name: 'DNS Query', exact: true }).click()
  const panel = page.getByTestId('dns-settings')
  await panel.waitFor({ state: 'visible' })
  if (managed)
    await page.waitForFunction(
      () =>
        (document.querySelector('#dns-enhanced-mode') as HTMLSelectElement)
          ?.value === 'redir-host',
    )
  else await page.getByTestId('dns-unavailable').waitFor()
  return {
    context,
    page,
    panel,
    writes: () => writes,
    yaml: () => yaml,
    reject: () => {
      rejectApply = true
    },
  }
}

async function screenshot(page: Page, name: string) {
  if (!process.env.DNS_SCREENSHOT_DIR) return
  mkdirSync(process.env.DNS_SCREENSHOT_DIR, { recursive: true })
  await page
    .getByTestId(
      name === 'managed-preview.png' ? 'dns-preview' : 'dns-settings',
    )
    .evaluate((element) => element.scrollIntoView({ block: 'start' }))
  await page.screenshot({
    path: resolve(process.env.DNS_SCREENSHOT_DIR, name),
    animations: 'disabled',
  })
}

describe('DNS editor in the browser', () => {
  it('shows capability feedback instead of fake-ip and a misleading save button', async () => {
    const test = await openPanel(false)
    try {
      expect(await test.panel.innerText()).toContain(
        'does not return or patch the DNS section',
      )
      expect(await test.panel.locator('#dns-enhanced-mode').count()).toBe(0)
      expect(test.writes()).toBe(0)
      await screenshot(test.page, 'hosted-after.png')
    } finally {
      await test.context.close()
    }
  })

  it('loads, reviews, applies and reads back DNS while retaining advanced fields', async () => {
    const test = await openPanel(true)
    try {
      const apply = test.panel.getByRole('button', {
        name: 'Validate and apply',
        exact: true,
      })
      expect(await apply.isDisabled()).toBe(true)
      await screenshot(test.page, 'managed-editor.png')
      await test.panel.locator('#dns-nameserver').fill('9.9.9.9\n1.1.1.1')
      await test.panel.locator('#dns-nameserver').press('Tab')
      await test.panel
        .getByRole('button', { name: 'Review changes', exact: true })
        .click()
      await test.page.getByTestId('dns-preview').waitFor()
      expect(await test.page.getByTestId('dns-preview').innerText()).toContain(
        '9.9.9.9',
      )
      await screenshot(test.page, 'managed-preview.png')
      test.page.once('dialog', (dialog) => dialog.accept())
      await apply.click()
      await expect.poll(() => test.writes()).toBe(1)
      await expect.poll(() => apply.isDisabled()).toBe(true)
      expect(test.yaml()).toContain('192.0.2.53')
      await test.panel
        .locator('summary')
        .filter({ hasText: 'Kernel configuration file' })
        .click()
      expect(await test.page.getByTestId('dns-runtime').innerText()).toContain(
        '9.9.9.9',
      )
      expect(await test.panel.innerText()).not.toContain('do-not-display')
    } finally {
      await test.context.close()
    }
  })

  it('blocks invalid YAML and preserves edits after a failed apply', async () => {
    const test = await openPanel(true)
    try {
      await test.panel
        .locator('summary')
        .filter({ hasText: 'Complete DNS section' })
        .click()
      await test.panel.locator('#dns-yaml').fill('dns: [')
      expect(
        await test.panel
          .getByRole('button', { name: 'Review changes', exact: true })
          .isDisabled(),
      ).toBe(true)
      await test.panel.locator('#dns-yaml').fill('dns:\n  enable: false\n')
      await test.panel
        .getByRole('button', { name: 'Review changes', exact: true })
        .click()
      await test.page.getByTestId('dns-preview').waitFor()
      test.reject()
      test.page.once('dialog', (dialog) => dialog.accept())
      await test.panel
        .getByRole('button', { name: 'Validate and apply', exact: true })
        .click()
      await expect
        .poll(() => test.panel.getByRole('alert').innerText())
        .toContain('kernel validation failed')
      expect(await test.panel.locator('#dns-yaml').inputValue()).toContain(
        'enable: false',
      )
      expect(test.yaml()).toBe(original)
    } finally {
      await test.context.close()
    }
  })

  it('keeps the complete editing workflow accessible at mobile width', async () => {
    const test = await openPanel(true, 390)
    try {
      expect(
        await test.panel.locator('#dns-proxy-server-nameserver').isVisible(),
      ).toBe(true)
      await screenshot(test.page, 'managed-mobile.png')
      expect(
        await test.page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true)
      await test.panel.locator('#dns-nameserver').fill('9.9.9.9')
      await test.panel.locator('#dns-nameserver').press('Tab')
      await test.panel
        .getByRole('button', { name: 'Review changes', exact: true })
        .click()
      await test.page.getByTestId('dns-preview').waitFor()
      test.page.once('dialog', (dialog) => dialog.accept())
      await test.panel
        .getByRole('button', { name: 'Validate and apply', exact: true })
        .click()
      await expect.poll(() => test.writes()).toBe(1)
    } finally {
      await test.context.close()
    }
  })
})
