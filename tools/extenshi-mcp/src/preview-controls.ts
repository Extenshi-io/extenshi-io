import type { Page } from 'playwright-core'
import type { PreviewView, Surface } from './preview-page.js'

type Installed = { close(): Promise<void>; browserVersion?: string }
export interface PreviewPackage {
	sha256: string
	read(file: string): Buffer | undefined
	launch(surface: Surface, signal: AbortSignal, onDisconnect: () => void): Promise<Installed>
}
export type PreparePreview = (options: {
	cwd: string
	artifactPath: string
	sha256?: string
	chromeVersion?: string
	signal: AbortSignal
}) => Promise<PreviewPackage>

// Bindings exist in every frame. Only the local controller can use them, and
// the only installable bytes come from the already verified package closure.
export async function bindPreviewControls(
	page: Page,
	controller: string,
	view: Omit<PreviewView, 'expires'>,
	zip?: PreviewPackage,
) {
	let active: { lifetime: AbortController; ready: Promise<Installed> } | undefined
	let closed = false
	let stopping: Promise<void> | undefined
	let capturing = false
	function stop() {
		if (!active) return stopping ?? Promise.resolve()
		const run = active
		active = undefined
		stopping = run.ready
			.then(
				(browser) => browser.close(),
				() => {},
			)
			.catch(() => {})
		run.lifetime.abort()
		return stopping
	}
	async function close() {
		closed = true
		await stop()
	}
	page.once('close', () => void close())
	page.once('crash', () => void close())
	await page.exposeBinding(
		'previewCommand',
		async ({ frame }, action: unknown, surface: Surface, sample: string) => {
			if (closed || frame !== page.mainFrame() || frame.url() !== `${controller}/`) return null
			if (action === 'stop') {
				await stop()
				return true
			}
			if (typeof surface !== 'string' || !Object.hasOwn(view.pages, surface)) return null
			if (action === 'capture') {
				if (capturing || active || typeof sample !== 'string' || !Object.hasOwn(view.samples, sample))
					return null
				capturing = true
				try {
					const element = page.locator('iframe:not([hidden])')
					const child = await (await element.elementHandle({ timeout: 3000 })).contentFrame()
					const expected = new URL(view.pages[surface] as string, view.origin)
					const matches = (url: URL) =>
						url.origin === expected.origin &&
						url.pathname === expected.pathname &&
						url.searchParams.get('sample') === sample
					if (!child) return null
					await child.waitForURL(matches, { timeout: 5000 })
					await child.waitForLoadState('load', { timeout: 5000 })
					const image = await element.screenshot({ type: 'png', animations: 'disabled', timeout: 5000 })
					if (!matches(new URL(child.url())) || image.length > 4 * 1024 * 1024) return null
					return `data:image/png;base64,${image.toString('base64')}`
				} catch {
					return null
				} finally {
					capturing = false
				}
			}
			if (action !== 'launch' || !zip || active || capturing) return null
			await stopping
			if (closed || active) return null
			const lifetime = new AbortController()
			function disconnected() {
				if (active?.lifetime !== lifetime) return
				void stop()
				void page.evaluate(() => window.dispatchEvent(new Event('preview-ended'))).catch(() => {})
			}
			const run = {
				lifetime,
				ready: Promise.resolve().then(() => zip.launch(surface, lifetime.signal, disconnected)),
			}
			active = run
			try {
				const browser = await run.ready
				if (active !== run) return null
				return browser.browserVersion ?? 'Chromium'
			} catch {
				if (active === run) await stop()
				return null
			}
		},
	)
	return { close }
}
