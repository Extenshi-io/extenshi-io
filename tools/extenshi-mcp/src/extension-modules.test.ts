import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { applyPatch } from 'diff'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerModuleTools } from './module-tools.js'
import { buildSource } from './template-sources.js'

let root: string
const file = (name: string) => path.join(root, 'extension', name)
const read = (name: string) => fs.readFileSync(file(name), 'utf8')
function write(name: string, value: string) {
	fs.mkdirSync(path.dirname(file(name)), { recursive: true })
	fs.writeFileSync(file(name), value)
}
const m = 'manifest.json'
function manifest(extra = {}) {
	write(
		m,
		`${JSON.stringify(
			{ manifest_version: 3, name: 'My $5 app', version: '1.2.3', key: 'project-id', ...extra },
			null,
			2,
		)}\n`,
	)
}
function connection() {
	const tools = new Map<string, (input: unknown) => Promise<string>>()
	registerModuleTools(
		(tool) => tools.set(tool.name, tool.execute as unknown as (input: unknown) => Promise<string>),
		root,
	)
	async function call(name: string, input: unknown) {
		const execute = tools.get(name)
		if (!execute) throw Error(name)
		return JSON.parse(await execute(input))
	}
	return {
		preview: (modules: string[], options = {}) =>
			call('plan_extension_modules', { dir: 'extension', browser: 'chrome', modules, ...options }),
		apply: (planId: string, extra = {}) =>
			call('apply_extension_modules', { planId, confirm: true, ...extra }),
	}
}
let preview: ReturnType<typeof connection>['preview']
let apply: ReturnType<typeof connection>['apply']
beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-module-'))
	manifest()
	const api = connection()
	preview = api.preview
	apply = api.apply
})
afterEach(() => {
	vi.restoreAllMocks()
	fs.rmSync(root, { recursive: true, force: true })
})
describe('existing extensions', () => {
	it.each(['chrome', 'edge', 'firefox'])(
		'previews the exact changes and preserves edits on repeat for %s',
		async (browser) => {
			const previous = { matches: ['https://example.net/*'], js: ['site.js'] }
			manifest({
				action: { default_title: 'Keep' },
				permissions: ['tabs'],
				content_scripts: [previous],
				browser_specific_settings: { gecko: { id: 'app@example.test' } },
			})
			write('site.js', '// custom')
			const before = read(m)
			const modules = [
				'sidepanel',
				'content',
				'devtools',
				'background',
				'popup',
				'options',
				'localization',
				'sync',
				'feedback',
				'subscription',
			]
			const options = { browser, matches: ['https://example.test/*'], target: 'popup' }
			const plan = await preview(modules, options)
			expect(plan.status).toBe('ready')
			expect(plan.addedPermissions).toEqual(browser === 'firefox' ? ['storage'] : ['storage', 'sidePanel'])
			expect(plan.addedMatches).toEqual(options.matches)
			expect(plan.warnings.join(' ')).toMatch(/disabled/)
			expect(fs.readdirSync(file('')).sort()).toEqual([m, 'site.js'])
			expect(read(m)).toBe(before)
			const result = await apply(plan.planId)
			expect(result.files.at(-1)).toBe(m)
			for (const change of plan.files) {
				expect(applyPatch(change.path === m ? before : '', change.diff)).toBe(read(change.path))
			}
			const updated = JSON.parse(read(m))
			expect(updated).toMatchObject({
				version: '1.2.3',
				key: 'project-id',
				action: { default_title: 'Keep' },
				browser_specific_settings: { gecko: { id: 'app@example.test' } },
				permissions: ['tabs', ...plan.addedPermissions],
			})
			expect(updated.content_scripts[0]).toEqual(previous)
			expect(updated.content_scripts[1].matches).toEqual(options.matches)
			expect(updated.background).toEqual(
				browser === 'firefox'
					? { scripts: ['extenshi-modules/background.js'] }
					: { service_worker: 'extenshi-modules/background.js' },
			)
			expect(Boolean(updated.sidebar_action)).toBe(browser === 'firefox')
			expect(Boolean(updated.side_panel)).toBe(browser !== 'firefox')
			expect(read('site.js')).toBe('// custom')
			expect(JSON.parse(read('_locales/en/messages.json')).extenshi_name.message).toBe('My $$5 app')
			write('extenshi-modules/sync.js', '// custom sync')
			write(
				updated.action.default_popup,
				read(updated.action.default_popup).replace('Ready to customize.', 'Custom'),
			)
			expect(await preview(modules, options)).toMatchObject({ status: 'unchanged', files: [], conflicts: [] })
			expect(read('extenshi-modules/sync.js')).toBe('// custom sync')
		},
	)
	it('extends a nested custom page without rewriting code, identity, config or translations', async () => {
		manifest({ name: '__MSG_title__', default_locale: 'de', options_page: 'ui/settings.html' })
		const html = '<body>\r\n<script>const tag="</body>"</script>\r\n</body>'
		write('ui/settings.html', html)
		fs.chmodSync(file('ui/settings.html'), 0o640)
		const config = 'globalThis.EXTENSHI_CONFIG={"FEEDBACK_FORM_URL":"https://private.example.test/"}'
		write('src/extenshi.config.js', config)
		const catalog = '{"title":{"message":"Benutzer"}}\n'
		for (const locale of ['de', 'fr']) write(`_locales/${locale}/messages.json`, catalog)
		const before = read(m)
		const plan = await preview(['feedback', 'localization'])
		expect(JSON.stringify(plan)).not.toContain('private.example')
		await apply(plan.planId)
		expect(read(m)).toBe(before)
		expect(read('ui/settings.html')).toContain(html.slice(0, -7))
		expect(read('ui/settings.html')).toContain('../extenshi-modules/feedback.js')
		expect(fs.statSync(file('ui/settings.html')).mode & 0o777).toBe(0o640)
		expect(read('src/extenshi.config.js')).toBe(config)
		expect(read('_locales/fr/messages.json')).toBe(catalog)
		expect(JSON.parse(read('_locales/de/messages.json'))).toMatchObject(JSON.parse(catalog))
	})
	it('collects conflicts without allowing a partial apply', async () => {
		manifest({
			background: { service_worker: 'mine.js' },
			action: { default_popup: 'custom.html' },
			optional_permissions: ['storage'],
			default_locale: 'en',
		})
		write('_locales/en/messages.json', '{"Extenshi_Name":{"message":"Private"}}')
		write('extenshi-modules/sync.js', '// mine')
		const plan = await preview(['sync', 'background', 'localization', 'popup'], { target: 'options' })
		expect(plan.status).toBe('conflict')
		expect(plan.planId).toBeUndefined()
		expect(plan.conflicts).toHaveLength(5)
		expect(fs.existsSync(file('extenshi-modules/options.html'))).toBe(false)
		expect(read('extenshi-modules/sync.js')).toBe('// mine')
	})
	it.each([
		'<body><a id="feedback"></a></body>',
		'<body><a id="feed&#98;ack"></a></body>',
		'<body><div id="extenshi-feedback"></div></body>',
		'<body><!-- extenshi:feedback --></body>',
		'<base href="/"><body></body>',
		'<body>',
	])('refuses ambiguous HTML %s', async (html) => {
		manifest({ action: { default_popup: 'ui.html' } })
		write('ui.html', html)
		expect((await preview(['feedback'], { target: 'popup' })).status).toBe('conflict')
	})
	it('updates the known starter asset list only and never runs the build', async () => {
		const build =
			buildSource([m], 'vanilla', { bundleConfig: false, subscription: false, localized: false }) +
			"throw Error('not executed')\n"
		write('build.mjs', build)
		await apply((await preview(['popup', 'feedback'])).planId)
		expect(read('build.mjs')).toContain('extenshi-modules/feedback.js')
		expect(read('build.mjs')).toContain("throw Error('not executed')")
		write('build.mjs', build.replace('const files =', 'const files = custom ||'))
		expect((await preview(['background'])).status).toBe('conflict')
	})
	it('requires the same connection, explicit approval, no overrides and a fresh unused plan', async () => {
		const { planId } = await preview(['options'])
		await expect(connection().apply(planId)).rejects.toThrow(/Unknown/)
		await expect(apply(planId, { confirm: false })).rejects.toThrow()
		await expect(apply(planId, { dir: 'elsewhere' })).rejects.toThrow()
		await apply(planId)
		await expect(apply(planId)).rejects.toThrow(/used/)
		const next = await preview(['popup'])
		vi.spyOn(Date, 'now').mockReturnValue(Date.parse(next.expiresAt))
		await expect(apply(next.planId)).rejects.toThrow(/expired/)
	})
	it.each([m, 'extenshi-modules/feedback.js', 'src/extenshi.config.js', 'build.mjs'])(
		'rejects stale input %s before writing',
		async (name) => {
			const plan = await preview(['feedback'])
			write(name, 'edited after preview')
			await expect(apply(plan.planId)).rejects.toThrow(/changed/)
			expect(read(name)).toBe('edited after preview')
			expect(fs.existsSync(file('extenshi-modules/options.html'))).toBe(false)
		},
	)
	it('confines manifest paths and rechecks missing parents and hard links', async () => {
		await expect(preview(['popup'], { dir: '..' })).rejects.toThrow()
		manifest({ options_page: '../outside.html' })
		await expect(preview(['sync'])).rejects.toThrow(/Unsafe/)
		manifest()
		const plan = await preview(['popup'])
		fs.symlinkSync(root, file('extenshi-modules'), 'dir')
		await expect(apply(plan.planId)).rejects.toThrow(/Symlink/)
		expect(fs.existsSync(path.join(root, 'popup.html'))).toBe(false)
		fs.linkSync(file(m), file('alias'))
		await expect(preview(['background'])).rejects.toThrow(/regular file/)
	})
	it('restores edited files and removes created files if switching the manifest fails', async () => {
		manifest({ options_page: 'ui.html' })
		write('ui.html', '<body>mine</body>')
		const before = read(m)
		const plan = await preview(['sync'])
		const rename = fs.renameSync
		vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
			if (path.basename(String(to)) === m) throw Error('disk error')
			rename(from, to)
		})
		await expect(apply(plan.planId)).rejects.toThrow()
		expect(fs.readdirSync(file('')).sort()).toEqual([m, 'ui.html'])
		expect(read('ui.html')).toBe('<body>mine</body>')
		expect(read(m)).toBe(before)
	})
	it('rejects ambiguous manifests and implicit or broad content matches', async () => {
		await expect(preview(['content'])).rejects.toThrow(/matches/)
		await expect(preview(['content'], { matches: ['<all_urls>'] })).rejects.toThrow()
		write(m, '{"name":"old","name":"new","version":"1","manifest_version":3}')
		await expect(preview(['options'])).rejects.toThrow(/Duplicate/)
	})
})
