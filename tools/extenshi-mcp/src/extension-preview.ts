import { existsSync } from 'node:fs'
import { extname } from 'node:path'
import { UserError } from 'fastmcp'
import type { Browser, BrowserContext, Page } from 'playwright-core'
import { z } from 'zod'
import { manifestSchema, readObject } from './extension-modules.js'
import { ModuleWorkspace, projectRoot, readWorkspaceAsset } from './module-workspace.js'
import { bindPreviewControls, type PreparePreview, type PreviewPackage } from './preview-controls.js'
import { labels, mountPreview, previewPage, type Surface } from './preview-page.js'
import { installPreviewRuntime, samples } from './preview-runtime.js'

import { bindSharing, mountSharing, type Sharing } from './preview-sharing.js'

export const previewRequest = z
	.object({
		dir: z
			.string()
			.min(1)
			.max(512)
			.optional()
			.describe('Trusted unpacked MV3 directory, e.g. dist. Use either dir or artifactPath.'),
		artifactPath: z
			.string()
			.min(1)
			.max(512)
			.optional()
			.describe('Chrome ZIP or extenshi-packages.json inside this workspace. Requires CLI 0.84.0+.'),
		sha256: z
			.string()
			.regex(/^[a-f0-9]{64}$/)
			.optional()
			.describe('Expected SHA-256 for a direct ZIP. Package manifests supply their own digest.'),
		chromeVersion: z
			.string()
			.regex(/^[1-9]\d{1,3}$/)
			.optional()
			.describe('Cached Chrome for Testing major for the installed window. No browser downloads.'),
		mode: z
			.enum(['emulation', 'gallery', 'installed'])
			.default('emulation')
			.describe(
				'Initial view. Installed opens the ZIP confirmation screen. Only a local click launches the real profile.',
			),
		trusted: z
			.literal(true)
			.describe('Confirm you trust this build to run local JavaScript in a temporary browser.'),
		surface: z
			.enum(['popup', 'options', 'sidepanel'])
			.optional()
			.describe('Initial page. Defaults to the first declared popup, options page or side panel.'),
		sample: z
			.enum(['article', 'product', 'empty'])
			.default('article')
			.describe('Synthetic active tab and selection. No external test page is loaded.'),
	})
	.strict()
type Request = z.infer<typeof previewRequest>
const controller = 'https://preview.invalid'
const origin = 'https://extension.invalid'
const types: Record<string, string> = {
	'.js': 'text/javascript',
	'.mjs': 'text/javascript',
	'.css': 'text/css',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.webp': 'image/webp',
	'.svg': 'image/svg+xml',
	'.gif': 'image/gif',
	'.ico': 'image/x-icon',
	'.woff2': 'font/woff2',
	'.woff': 'font/woff',
	'.ttf': 'font/ttf',
}
const lifetime = 15 * 60 * 1000

export function readPreview(cwd: string, input: Request, zip?: PreviewPackage) {
	const root = zip ? undefined : projectRoot(cwd, input.dir ?? '.')
	const workspace = root ? new ModuleWorkspace(root) : undefined
	function read(file: string) {
		if (workspace) return workspace.read(file)
		const bytes = zip?.read(file)
		if (!bytes) return null
		if (bytes.length > 512 * 1024) throw new UserError('Expected a preview document up to 512 KiB.')
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
	}
	const manifest = readObject(read('manifest.json') ?? '', 'manifest.json')
	const parsed = manifestSchema.safeParse(manifest)
	if (!parsed.success || parsed.data.theme) throw new UserError('Select an unpacked MV3 extension build.')
	const data = parsed.data
	const pages: Partial<Record<Surface, string>> = {}
	const documents = new Map<string, string>()
	for (const [id, value] of Object.entries({
		popup: data.action?.default_popup,
		options: data.options_ui?.page ?? data.options_page,
		sidepanel: data.side_panel?.default_path ?? data.sidebar_action?.default_panel,
	})) {
		if (!value) continue
		const file = value.replace(/^\.?\//, '')
		if (
			file.split('/').some((part) => !/^[_a-zA-Z0-9][a-zA-Z0-9_ .-]*$/.test(part)) ||
			!/\.html?$/i.test(file)
		)
			throw new UserError('Preview requires local static HTML entry points.')
		const html = read(file)
		if (!html) throw new UserError('A declared extension page is missing. Build the project first.')
		documents.set(file, html)
		pages[id as Surface] = file
	}
	const surface = input.surface ?? (Object.keys(pages)[0] as Surface | undefined)
	if (!surface || !pages[surface])
		throw new UserError(
			'The selected build does not declare the requested popup, options page or side panel.',
		)
	const messages: Record<string, string> = Object.create(null)
	if (data.default_locale) {
		const file = `_locales/${data.default_locale}/messages.json`
		const catalog = readObject(read(file) ?? '', file)
		for (const [key, item] of Object.entries(catalog)) {
			if (item && typeof item === 'object' && 'message' in item && typeof item.message === 'string')
				messages[key.toLowerCase()] = item.message
		}
	}
	const key = /^__MSG_(.+)__$/.exec(data.name)?.[1]?.toLowerCase()
	const name = key ? (messages[key] ?? data.name) : data.name
	const cache = new Map<string, Buffer>()
	let remaining = 16 * 1024 * 1024
	// Resolve runtime assets on demand. No disk-backed HTTP listener, directory listing,
	// arbitrary HTML, source maps, environment files or parent/symlink traversal.
	function asset(file: string) {
		const contentType = types[extname(file).toLowerCase()]
		if (!contentType || file.split('/').includes('node_modules')) return
		let body = cache.get(file)
		if (!body) {
			if (cache.size >= 256) return
			const limit = Math.min(remaining, 4 * 1024 * 1024)
			const bytes = root ? readWorkspaceAsset(root, file, limit)?.bytes : zip?.read(file)
			if (!bytes || bytes.length > limit) return
			body = bytes
			remaining -= body.length
			cache.set(file, body)
		}
		return { body, contentType }
	}
	return {
		view: {
			pages,
			surface,
			name,
			version: data.version,
			labels,
			samples,
			sample: input.sample,
			origin,
			mode: input.mode,
			sha256: zip?.sha256,
		},
		zip,
		fixture: { manifest, messages, samples, origin },
		documents,
		asset,
	}
}

const headers = {
	'Cache-Control': 'no-store',
	'X-Content-Type-Options': 'nosniff',
	'Referrer-Policy': 'no-referrer',
}
const framePolicy = `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors ${controller}`

export async function showPreview(
	context: BrowserContext,
	build: ReturnType<typeof readPreview>,
	expires: number,
	share?: Sharing,
) {
	await context.addInitScript(installPreviewRuntime, build.fixture)
	const page = await context.newPage()
	if (share) await bindSharing(page, controller, build.view, share)
	const controls = await bindPreviewControls(page, controller, build.view, build.zip)
	await context.route('**/*', async (route) => {
		const request = route.request()
		try {
			const url = new URL(request.url())
			if (request.method() !== 'GET') return await route.abort()
			if (
				request.isNavigationRequest() &&
				request.frame() === page.mainFrame() &&
				url.href === `${controller}/`
			) {
				return await route.fulfill({
					contentType: 'text/html; charset=utf-8',
					body: previewPage,
					headers: {
						...headers,
						'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-src ${origin}; frame-ancestors 'none'; base-uri 'none'`,
					},
				})
			}
			if (url.origin === origin && request.frame().parentFrame() === page.mainFrame()) {
				const file = decodeURIComponent(url.pathname.slice(1))
				if (request.isNavigationRequest()) {
					const html = build.documents.get(file)
					if (html)
						return await route.fulfill({
							contentType: 'text/html; charset=utf-8',
							body: html,
							headers: { ...headers, 'Content-Security-Policy': framePolicy },
						})
				} else {
					const asset = build.asset(file)
					if (asset) return await route.fulfill({ ...asset, headers })
				}
			}
		} catch {
			// A refused path or a closed target must never fall through to the network.
		}
		await route.abort().catch(() => {})
	})
	page.on('pageerror', () => warn(page))
	page.on('requestfailed', (request) => {
		if (['stylesheet', 'script'].includes(request.resourceType())) warn(page)
	})
	await page.goto(`${controller}/`, { timeout: 10000 })
	const [frame, mode] = await Promise.all([
		page.waitForEvent('framenavigated', {
			predicate: (f) => f.parentFrame() === page.mainFrame() && f.url().startsWith(`${origin}/`),
			timeout: 10000,
		}),
		page.evaluate(mountPreview, { ...build.view, expires }),
	])
	await frame.waitForLoadState('load', { timeout: 10000 })
	await frame.locator('body').waitFor({ state: 'attached', timeout: 10000 })
	await page.evaluate(mountSharing, { ...build.view, enabled: !!share })
	if (mode !== build.view.mode) throw new UserError('Could not open the requested preview mode.')
	return { page, controls }
}

function warn(page: Page) {
	void page
		.locator('#status')
		.evaluate((el) => {
			el.textContent = 'Some code could not run. Check the build and simulated API limits.'
		})
		.catch(() => {})
}

async function launch() {
	const { chromium } = await import('playwright-core')
	return chromium.launch({
		headless: false,
		chromiumSandbox: true,
		timeout: 15000,
		...(existsSync(chromium.executablePath()) ? {} : { channel: 'chrome' }),
		args: ['--disable-background-networking', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
	})
}

export class ExtensionPreview {
	private browser?: Browser
	private controls?: Awaited<ReturnType<typeof bindPreviewControls>>
	private preparing?: Promise<PreviewPackage>
	private starting?: Promise<Browser>
	private closed = false
	private timer?: ReturnType<typeof setTimeout>
	constructor(
		private readonly startBrowser = launch,
		private readonly share?: Sharing,
	) {}
	private async close(browser: Browser) {
		if (this.browser !== browser) return
		clearTimeout(this.timer)
		const controls = this.controls
		this.controls = undefined
		this.browser = undefined
		await controls?.close()
		await browser.close().catch(() => {})
	}
	async open(cwd: string, input: Request, signal: AbortSignal, prepare?: PreparePreview) {
		if (this.closed || signal.aborted) throw new UserError('Preview cancelled.')
		if (this.preparing || this.starting || this.browser)
			throw new UserError('Close the current preview window before starting another.')
		let browser: Browser | undefined
		const cancel = () => {
			if (browser) void this.close(browser)
		}
		try {
			if (Boolean(input.dir) === Boolean(input.artifactPath))
				throw new UserError('Provide exactly one of dir or artifactPath.')
			if (!input.artifactPath && (input.sha256 || input.chromeVersion || input.mode === 'installed'))
				throw new UserError('Installed preview and ZIP settings require artifactPath.')
			let zip: PreviewPackage | undefined
			if (input.artifactPath) {
				if (!prepare)
					throw new UserError('Install @extenshi/cli 0.84.0 or later alongside MCP to preview a ZIP.')
				this.preparing = prepare({
					cwd,
					artifactPath: input.artifactPath,
					sha256: input.sha256,
					chromeVersion: input.chromeVersion,
					signal,
				})
				try {
					zip = await this.preparing
				} catch (error) {
					if (error instanceof UserError) throw error
					throw new UserError(
						'Cannot verify the Chrome ZIP. Check the workspace path, manifest references and expected SHA-256.',
					)
				}
				if (this.closed || signal.aborted) throw new UserError('Preview cancelled.')
			}
			const build = readPreview(cwd, input, zip)
			this.starting = this.startBrowser()
			browser = await this.starting
			this.browser = browser
			const active = browser
			browser.once('disconnected', () => void this.close(active))
			signal.addEventListener('abort', cancel, { once: true })
			if (this.closed || signal.aborted) throw new UserError('Preview cancelled.')
			const expires = Date.now() + lifetime
			this.timer = setTimeout(() => void this.close(active), lifetime)
			this.timer.unref()
			const context = await browser.newContext({
				viewport: { width: 1160, height: 800 },
				acceptDownloads: false,
				offline: true,
				serviceWorkers: 'block',
			})
			const { page, controls } = await showPreview(context, build, expires, this.share)
			this.controls = controls
			page.once('close', () => void this.close(active))
			page.once('crash', () => void this.close(active))
			page.on('framenavigated', (frame) => {
				if (frame === page.mainFrame()) void this.close(active)
			})
			if (page.isClosed() || signal.aborted || this.closed) throw new UserError('Preview closed.')
			return {
				status: 'opened',
				mode: input.mode,
				...(zip ? { sha256: zip.sha256, installed: 'requires-local-confirmation' } : {}),
				sharing: this.share ? 'requires-local-confirmation' : 'requires-api-key',
				matrixEvidence: false,
				surface: build.view.surface,
				surfaces: Object.keys(build.view.pages),
				sample: input.sample,
				expiresAt: new Date(expires).toISOString(),
				limits:
					'Gallery and emulation use sample data. Screenshots stay local unless you select and upload them in Gallery. A confirmed installed run can access the network. Close the preview to discard its profiles.',
			}
		} catch (error) {
			if (browser) await this.close(browser)
			if (signal.aborted || this.closed) throw new UserError('Preview cancelled.')
			if (error instanceof UserError) throw error
			throw new UserError(
				this.starting && !browser
					? 'Could not launch a sandboxed browser. Install Chrome or matching Playwright Chromium on a local desktop.'
					: 'Cannot preview this build. Check the local directory, HTML entry points and supported assets.',
			)
		} finally {
			this.preparing = undefined
			this.starting = undefined
			signal.removeEventListener('abort', cancel)
		}
	}
	async shutdown() {
		this.closed = true
		await this.preparing?.catch(() => {})
		await this.starting?.catch(() => {})
		if (this.browser) await this.close(this.browser)
	}
}
