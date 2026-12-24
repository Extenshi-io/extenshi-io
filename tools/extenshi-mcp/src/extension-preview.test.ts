import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Browser } from 'playwright-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExtensionPreview, previewRequest, readPreview } from './extension-preview.js'
import { samples } from './preview-runtime.js'
import { modulePanel, starterCopy } from './starter-modules.js'
import { taskSource, uiSource } from './template-sources.js'

let root: string
const input = previewRequest.parse({ dir: 'dist', trusted: true })
const signal = () => new AbortController().signal
const file = (p: string) => path.join(root, 'dist', p)
function write(p: string, body: string) {
	fs.mkdirSync(path.dirname(file(p)), { recursive: true })
	fs.writeFileSync(file(p), body)
}
function manifest(extra: Record<string, unknown> = {}) {
	write('manifest.json', JSON.stringify({ manifest_version: 3, version: '1.0', name: 'Demo', ...extra }))
}
beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-preview-'))
	manifest({ action: { default_popup: 'ui/popup.html' } })
	write('ui/popup.html', '<body>Preview</body>')
})
afterEach(() => {
	vi.restoreAllMocks()
	fs.rmSync(root, { recursive: true, force: true })
})
describe('interactive preview', () => {
	it('requires one source, a compatible CLI for ZIPs and no directory installation', async () => {
		const start = vi.fn()
		const preview = new ExtensionPreview(start)
		const request = previewRequest.parse({ artifactPath: 'test.zip', trusted: true })
		await expect(preview.open(root, { ...request, dir: 'dist' }, signal())).rejects.toThrow(/exactly one/)
		await expect(preview.open(root, { ...input, mode: 'installed' }, signal())).rejects.toThrow(
			/artifactPath/,
		)
		await expect(preview.open(root, request, signal())).rejects.toThrow(/0.84.0/)
		await expect(
			preview.open(root, request, signal(), async () => {
				throw new Error('/private/path')
			}),
		).rejects.toThrow(/Cannot verify/)
		expect(start).not.toHaveBeenCalled()
	})
	it('requires trust, refuses extra launch settings and rejects missing or unsupported surfaces', () => {
		for (const opts of [
			{},
			{ trusted: false },
			{ trusted: true, url: 'https://example.test' },
			{ trusted: true, executablePath: 'custom' },
			{ trusted: true, sample: 'other' },
		])
			expect(previewRequest.safeParse({ dir: 'dist', ...opts }).success).toBe(false)
		expect(() => readPreview(root, { ...input, surface: 'options' })).toThrow(/declare/)
		manifest({ manifest_version: 2 })
		expect(() => readPreview(root, input)).toThrow(/MV3/)
		manifest({ options_page: 'settings.html' })
		expect(() => readPreview(root, input)).toThrow(/missing/)
	})
	it('reads the default locale and both browser declarations without executing code', () => {
		write('_locales/fr/messages.json', '{"TITLE":{"message":"Lecture"}}')
		for (const sidebar of [
			{ sidebar_action: { default_panel: 'ui/popup.html' } },
			{ side_panel: { default_path: 'ui/popup.html' } },
		]) {
			manifest({ ...sidebar, default_locale: 'fr', name: '__MSG_title__', options_page: './ui/popup.html' })
			const build = readPreview(root, { ...input, surface: 'sidepanel' })
			expect(build.view).toMatchObject({
				name: 'Lecture',
				pages: { sidepanel: 'ui/popup.html', options: 'ui/popup.html' },
			})
			expect(build.fixture.messages.title).toBe('Lecture')
		}
	})
	it('refuses traversal, symlinks, oversized assets, unrecognized formats and arbitrary HTML', () => {
		const build = readPreview(root, input)
		for (const p of ['.env', 'data.json', 'src.js.map', 'ui/popup.html', 'node_modules/project/index.js'])
			expect(build.asset(p)).toBeUndefined()
		expect(() => readPreview(root, { ...input, dir: '..' })).toThrow()
		fs.symlinkSync(root, file('link'), 'dir')
		for (const p of ['link/entry.js', '../other.js', 'file:abc.js']) expect(() => build.asset(p)).toThrow()
		write('large.js', ' '.repeat(4 * 1024 * 1024 + 1))
		expect(() => build.asset('large.js')).toThrow()
		manifest({ options_ui: { page: '../outside.html' } })
		expect(() => readPreview(root, input)).toThrow()
	})
	it('rejects concurrent and cancelled launches and closes a browser that finishes starting after shutdown', async () => {
		let resolve!: (browser: Browser) => void
		const launch = vi.fn(
			() =>
				new Promise<Browser>((done) => {
					resolve = done
				}),
		)
		const preview = new ExtensionPreview(launch)
		await expect(preview.open(root, input, AbortSignal.abort())).rejects.toThrow(/cancelled/)
		const first = preview.open(root, input, signal())
		await expect(preview.open(root, input, signal())).rejects.toThrow(/Close/)
		const shutdown = preview.shutdown()
		const close = vi.fn(async () => {})
		resolve({ once: vi.fn(), close } as unknown as Browser)
		await expect(first).rejects.toThrow(/cancelled/)
		await shutdown
		expect(close).toHaveBeenCalledOnce()
		expect(launch).toHaveBeenCalledOnce()
	})
	it('does not expose local path or browser process details on launch failure', async () => {
		const preview = new ExtensionPreview(async () => {
			throw new Error('private command line')
		})
		await expect(preview.open(root, input, signal())).rejects.toThrow(/Install Chrome/)
	})
})

it.skipIf(process.env.EXTENSHI_TEST_PREVIEW !== '1')(
	'runs real starter JS with sample data, tabs, storage, reset and blocked network',
	async () => {
		const { chromium } = await import('playwright-core')
		let browser!: Browser
		const preview = new ExtensionPreview(async () => {
			browser = await chromium.launch({
				channel: fs.existsSync(chromium.executablePath()) ? undefined : 'chrome',
				headless: true,
				chromiumSandbox: true,
			})
			return browser
		})
		manifest({
			name: '<img src=x>',
			action: { default_popup: 'ui/popup.html' },
			options_ui: { page: 'ui/options.html' },
			side_panel: { default_path: 'panel.html' },
		})
		const copy = starterCopy(false)
		const modules = modulePanel(['feedback', 'sync', 'subscription'], copy, 'standalone')
		write(
			'ui/popup.html',
			`<body><div id="starter"></div>${modules.html}
	<script type="module" src="starter.js"></script><script type="module" src="modules.js"></script></body>`,
		)
		write('ui/task.js', taskSource('text-selection', copy))
		write('ui/starter.js', uiSource('text-selection', 'vanilla', copy))
		write(
			'ui/modules.js',
			`globalThis.EXTENSHI_CONFIG={FEEDBACK_FORM_URL:"https://form.example/"}
${modules.script}`,
		)
		write('ui/options.html', '<body>Settings <script src="read.js"></script></body>')
		write(
			'ui/read.js',
			`chrome.storage.sync.get(null,values=>{document.body.dataset.saved=String(values['extenshi.starter.compact'])})`,
		)
		write('panel.html', '<body>Panel</body>')
		try {
			const result = await preview.open(root, input, signal())
			expect(result).toMatchObject({
				mode: 'emulation',
				matrixEvidence: false,
				surfaces: ['popup', 'options', 'sidepanel'],
			})
			expect(JSON.stringify(result)).not.toContain('img')
			const page = browser.contexts()[0].pages()[0]
			page.setDefaultTimeout(4000)
			expect(await page.locator('#name').textContent()).toBe('<img src=x>')
			const frame = page.frameLocator('iframe')
			for (const key of ['article', 'product', 'empty'] as const) {
				if (key !== 'article') await page.locator('#sample').selectOption(key)
				await page.frames()[1].waitForURL((url) => url.searchParams.get('sample') === key)
				// Chromium can initially dispatch the pointer to the iframe element in the
				// parent. Wait for a real pointer event in the child before clicking once.
				const button = frame.locator('#starter button')
				await button.evaluate((el) =>
					el.addEventListener('pointerover', () => el.setAttribute('data-pointed', ''), { once: true }),
				)
				await vi.waitFor(
					async () => {
						await page.mouse.move(0, 0)
						await button.hover()
						expect(await button.getAttribute('data-pointed')).toBe('')
					},
					{ timeout: 4000 },
				)
				await button.click()
				await frame.getByText(samples[key].selection || 'Select text on the page and try again.').waitFor()
			}
			await frame.locator('#feedback').click()
			await page.getByText('Links stay closed in this demo.').waitFor()
			expect(
				await frame.locator('body').evaluate(async () => {
					try {
						await fetch('https://outside.example/test')
						return false
					} catch {
						return true
					}
				}),
			).toBe(true)
			await frame.locator('#subscription').click()
			await frame.getByText('Test subscription active.').waitFor()
			await frame.locator('#compact').click()
			await frame.getByText(/Preference saved/).waitFor()
			await page.getByRole('button', { name: 'Options' }).click()
			await frame.locator('body[data-saved=true]').waitFor()
			await page.getByRole('button', { name: 'Side panel' }).click()
			await frame.getByText('Panel').waitFor()
			await page.locator('#reset').click()
			await frame.locator('#compact:enabled').waitFor()
			expect(await frame.locator('#compact').isChecked()).toBe(false)
			expect(await page.locator('#sample').inputValue()).toBe('article')
			expect(browser.contexts()[0].pages()).toHaveLength(1)
			const disconnected = new Promise<void>((done) => browser.once('disconnected', () => done()))
			await page.close()
			await disconnected
		} finally {
			await preview.shutdown()
		}
	},
	30000,
)

it.skipIf(process.env.EXTENSHI_TEST_PREVIEW !== '1')(
	'keeps screenshots local and the installed profile behind a controller click',
	async () => {
		const { chromium } = await import('playwright-core')
		let browser!: Browser
		const preview = new ExtensionPreview(async () => {
			browser = await chromium.launch({
				channel: fs.existsSync(chromium.executablePath()) ? undefined : 'chrome',
				headless: true,
				chromiumSandbox: true,
			})
			return browser
		})
		const sha256 = 'a'.repeat(64)
		const close = vi.fn(async () => {})
		const launch = vi.fn(async () => ({ browserVersion: '161', close }))
		const files = new Map([
			[
				'manifest.json',
				JSON.stringify({
					name: 'Demo',
					version: '1.0',
					manifest_version: 3,
					action: { default_popup: 'popup.html' },
					options_ui: { page: 'settings.html' },
				}),
			],
			['popup.html', '<body><input id="note">Page</body>'],
			['settings.html', '<body>Options</body>'],
		])
		const request = previewRequest.parse({ artifactPath: 'test.zip', sha256, trusted: true, mode: 'gallery' })
		try {
			const result = await preview.open(root, request, signal(), async () => ({
				sha256,
				launch,
				read: (file) => (files.has(file) ? Buffer.from(files.get(file) as string) : undefined),
			}))
			expect(result).toMatchObject({ mode: 'gallery', matrixEvidence: false, sha256 })
			expect(JSON.stringify(result)).not.toContain('data:image')
			const page = browser.contexts()[0].pages()[0]
			page.setDefaultTimeout(4000)
			const mode = (id: string) => page.locator(`[data-mode=${id}]`).click()
			const shots = page.locator('#shots button')
			expect(await shots.count()).toBe(2)
			await page.click('#share')
			await page.locator('#files input').first().check()
			expect(await page.isDisabled('#create-link')).toBe(true)
			expect(await page.textContent('#share-status')).toContain('EXTENSHI_API_KEY')
			await page.click('#close-sharing')
			expect(await shots.first().locator('img').getAttribute('src')).toMatch(/^data:image\/png;base64,/)
			await shots.first().click()
			await page.locator('#remove').click()
			expect(await shots.count()).toBe(1)
			await page.locator('#clear').click()
			const note = page.frameLocator('iframe').locator('#note')
			await note.fill('Keep local')
			await mode('gallery')
			await page.locator('#shots button').first().waitFor()
			await mode('emulation')
			expect(await note.inputValue()).toBe('Keep local')
			await page.locator('#save').click()
			await page.locator('#save:enabled').waitFor()
			expect(await shots.count()).toBe(3)
			expect(
				await note.evaluate(() => Reflect.get(window, 'previewCommand')('launch', 'popup', 'article')),
			).toBeNull()
			await mode('installed')
			expect(await page.locator('#hash').textContent()).toBe(sha256)
			await page.locator('#launch').evaluate((button) => (button as HTMLButtonElement).click())
			expect(launch).not.toHaveBeenCalled()
			await page.locator('#launch').click()
			await page.locator('#stop').waitFor()
			expect(launch).toHaveBeenCalledOnce()
			await mode('emulation')
			await note.waitFor()
			expect(close).toHaveBeenCalledOnce()
			expect(await note.inputValue()).toBe('Keep local')
			await mode('installed')
			await page.locator('#launch').click()
			await page.locator('#stop').waitFor()
			await preview.shutdown()
			expect(close).toHaveBeenCalledTimes(2)
		} finally {
			await preview.shutdown()
		}
	},
	30000,
)
