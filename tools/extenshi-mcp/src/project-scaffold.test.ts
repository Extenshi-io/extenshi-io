import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { extensionTestsFileSchema } from '@extenshi/contracts'
import { describe, expect, it } from 'vitest'
import { moduleRequest, planModules } from './extension-modules.js'
import type { ExtensionTemplateId } from './extension-templates.js'
import { projectScaffold } from './project-scaffold.js'
import {
	type Browser,
	examples,
	type Task,
	templateBrowser,
	templateFramework,
	templateModule,
	templateTask,
} from './template-catalog.js'

// The public standalone MCP mirror does not include the Dojo generator.
const shared = existsSync(new URL('../../../shared-types/package.json', import.meta.url))
	? {
			manifest: await import('shared-types/extension-manifest.js'),
			scaffold: await import('shared-types/extension-scaffold.js'),
		}
	: null

function project(browser: Browser, templates: ExtensionTemplateId[], feedbackFormUrl: string | null = null) {
	if (!shared) throw new Error('Missing Dojo generator')
	const files = shared.scaffold.buildExtensionTemplate({
		browser,
		templates,
		projectId: '11111111-1111-4111-8111-111111111111',
		draft: {
			...shared.manifest.EMPTY_MANIFEST_DRAFT,
			name: 'Timer',
			geckoId: 'timer@test.invalid',
			description: 'Time a session.',
			firefoxNoDataCollection: true,
		},
		uninstallSurveyUrl: null,
		feedbackFormUrl,
		privacy: null,
		instructions: null,
		locales: ['fr'],
	})
	return { browser, templates, files, uninstallSurveyUrl: 'https://private.example.test/' }
}
const matrix = templateBrowser.options.flatMap((browser) =>
	templateFramework.options.flatMap((framework) =>
		templateTask.options.map((task) => ({ browser, framework, task })),
	),
)

describe.skipIf(!shared)('versioned project starters', () => {
	it.each(matrix)('$browser / $framework / $task builds on the original scaffold', (options) => {
		const { browser, framework, task } = options
		const surface = examples[task].surface ?? 'popup'
		const raw = project(browser, [surface, 'content', 'overlay'])
		const original = structuredClone(raw)
		const view = projectScaffold(raw, { ...options, preview: true }) as {
			files: Array<{ path: string; bytes: number }>
			template: { version: string; minimumPermissions: string[]; exampleTest: unknown }
		}
		const full = projectScaffold(raw, options) as typeof raw
		expect(raw).toEqual(original)
		expect(JSON.stringify(view)).not.toMatch(/private\.example|"content":|"uninstallSurveyUrl"/)
		expect(view.template.version).toBe('1.1.0')
		expect(view.files.map((f) => [f.path, f.bytes])).toEqual(
			full.files.map((f) => [f.path, Buffer.byteLength(f.content, f.encoding)]),
		)
		const files = new Map(full.files.map((f) => [f.path, f.content]))
		expect(files.size).toBe(full.files.length)
		for (const file of raw.files.filter(
			(f) =>
				f.path.startsWith('_locales/') ||
				['src/extenshi.config.js', 'src/background.js', 'src/content.js', 'src/overlay.js'].includes(f.path),
		))
			expect(files.get(file.path)).toBe(file.content)
		const manifest = JSON.parse(files.get('manifest.json') ?? '')
		expect(manifest.permissions ?? []).toEqual(view.template.minimumPermissions)
		expect(manifest.host_permissions ?? []).toEqual([])
		if (task === 'ai-assistant') {
			expect(manifest.permissions ?? []).toEqual(browser === 'firefox' ? [] : ['sidePanel'])
			expect(files.get('src/task.js')).not.toMatch(/fetch\(|https:/)
		}
		if (task === 'declarative-net-request') {
			const rules = manifest.declarative_net_request.rule_resources
			expect(JSON.parse(files.get(rules[0].path) ?? '')[0].condition).toEqual({
				urlFilter: '|https://example.com/demo-ad/',
				resourceTypes: ['image'],
			})
		}
		if (task === 'text-selection') expect(manifest.permissions).toEqual(['activeTab', 'scripting'])
		const scenario = extensionTestsFileSchema.parse(JSON.parse(files.get('extenshi.tests.json') ?? ''))
		expect(view.template.exampleTest).toEqual(JSON.parse(files.get('extenshi.tests.json') ?? ''))
		expect(scenario.provenance.source).toBe('draft')
		expect(scenario.scenarios[0].open).toBe(
			surface === 'popup' ? 'popup' : browser === 'firefox' ? 'sidebar' : 'side_panel',
		)
		expect(files.get(`src/${surface}.html`)).toContain('type="module" src="starter.js"')
		expect(files.get('build.mjs')).not.toMatch(/CHROMEWEBSTORE|README|\.github|extenshi\.tests/)
		expect(files.get('build.mjs')?.includes("writeFile('dist/src/background.js'")).toBe(browser !== 'firefox')
		const workflow = files.get('.github/workflows/extenshi-verify.yml')
		expect(workflow).toContain('npm run build')
		expect(workflow).toContain('PACKAGE_DIR=$SOURCE_DIR/dist')
		expect(workflow).toContain('extenshi" package "$PACKAGE_DIR"')
		expect(workflow).toContain('persist-credentials: false')
		if (browser === 'firefox') expect(files.get('README.md')).toContain('dist/manifest.json')
		expect(files.has('tsconfig.json')).toBe(framework !== 'vanilla')
		expect(files.has('src/starter.js')).toBe(framework === 'vanilla')
	})
	it('refuses mismatched manifest entries and malformed manifests without leaking contents', () => {
		const raw = project('chrome', ['popup'])
		const manifest = raw.files.find((f) => f.path === 'manifest.json')
		if (!manifest) throw new Error('Missing fixture manifest')
		manifest.content = '{"manifest_version":3}'
		expect(() => projectScaffold(raw, { task: 'starter' })).toThrow(/selected starter surface/)
		manifest.content = 'private project data'
		expect(() => projectScaffold(raw, { preview: true })).toThrow(
			/^This scaffold needs a valid Manifest V3 manifest\.$/,
		)
	})
	it('keeps the original response for an empty module list', () => {
		const raw = project('chrome', ['popup'])
		expect(projectScaffold(raw, { modules: [] })).toBe(raw)
	})
	const combinations = Array.from({ length: 15 }, (_, index) => ({
		modules: templateModule.options.filter((_, bit) => (index + 1) & (1 << bit)),
	}))
	it.each(combinations)('includes only the modules and permissions selected for $modules', ({ modules }) => {
		const raw = project('chrome', ['popup'], 'https://feedback.extenshi.io/private-form')
		const view = projectScaffold(raw, { modules, preview: true }) as {
			template: {
				modules: { id: string }[]
				commands: string[]
				permissions: string[]
				generatedFiles: string[]
			}
			files: { path: string; bytes: number }[]
		}
		const full = projectScaffold(raw, { modules: [...modules].reverse() }) as typeof raw
		const files = new Map(full.files.map((f) => [f.path, f.content]))
		const subscription = modules.includes('subscription')
		const localized = modules.includes('localization')
		const source = files.get('src/modules.js') ?? ''
		const pkg = JSON.parse(files.get('package.json') ?? '')
		expect(view.template.modules.map((m) => m.id)).toEqual(modules)
		expect(view.files.map((f) => [f.path, f.bytes])).toEqual(
			full.files.map((f) => [f.path, Buffer.byteLength(f.content, f.encoding)]),
		)
		expect(JSON.stringify(view)).not.toContain('private-form')
		expect(view.template.permissions).toEqual(modules.includes('sync') ? ['storage'] : [])
		const tests = extensionTestsFileSchema.parse(JSON.parse(files.get('extenshi.tests.json') ?? ''))
		expect(tests.scenarios[0].steps).toContainEqual(
			localized
				? { waitFor: '#starter button', state: 'visible' }
				: expect.objectContaining({ expectText: 'Try the starter' }),
		)
		expect(source.includes('storage.sync.set')).toBe(modules.includes('sync'))
		expect(source.includes('FEEDBACK_FORM_URL')).toBe(modules.includes('feedback'))
		expect(source.includes('mock: true')).toBe(subscription)
		expect(source).not.toMatch(/fetch\(|openCheckout|PAY_PUBLISHABLE_KEY/)
		expect(pkg.devDependencies?.['@extenshi/pay']).toBe(subscription ? '0.13.0' : undefined)
		expect(pkg.extenshi?.starter?.subscription).toBe(subscription ? 'mock' : undefined)
		expect(view.template.generatedFiles.includes('dist/src/modules.js')).toBe(subscription)
		expect(view.template.commands.includes('npm install --ignore-scripts')).toBe(subscription)
		expect(files.has('src/messages.js')).toBe(localized)
		const messages = JSON.parse(files.get('_locales/en/messages.json') ?? '')
		expect(!!messages.extenshiStarterButton).toBe(localized)
		expect(!!messages.extenshiStarterCompact).toBe(localized && modules.includes('sync'))
		expect(messages.extenshiStarterPrompt).toBeUndefined()
		expect(files.get('src/extenshi.config.js')).toBe(
			raw.files.find((f) => f.path === 'src/extenshi.config.js')?.content,
		)
		expect(files.get('localization.json')).toBe(
			raw.files.find((f) => f.path === 'localization.json')?.content,
		)
	})
	it('keeps translated files and existing source entries, rejects case-insensitive key conflicts', () => {
		const raw = project('firefox', ['sidepanel'])
		const translated = {
			path: '_locales/fr/messages.json',
			encoding: 'utf-8' as const,
			role: 'package' as const,
			content: '{"extensionName":{"message":"Lecteur"}}',
		}
		raw.files.push(translated)
		const source = raw.files.find((f) => f.path === '_locales/en/messages.json')
		if (!source) throw new Error('Missing fixture messages')
		const original = JSON.parse(source.content)
		const full = projectScaffold(raw, {
			modules: ['localization', 'sync', 'sync'],
			task: 'ai-assistant',
		}) as typeof raw
		expect(full.files.find((f) => f.path === translated.path)).toEqual(translated)
		expect(JSON.parse(full.files.find((f) => f.path === source.path)?.content ?? '')).toMatchObject({
			...original,
			extenshiStarterPrompt: { message: expect.any(String) },
		})
		expect(full.files.find((f) => f.path === 'build.mjs')?.content).toContain("readdir('_locales'")
		expect(
			full.files.find((f) => f.path === 'src/modules.js')?.content.match(/storage\.sync\.set/g),
		).toHaveLength(1)
		source.content = '{"EXTENSHIStarterButton":{"message":"Mine"}}'
		expect(() => projectScaffold(raw, { modules: ['localization'] })).toThrow(/conflicts/)
	})
	it.each([
		null,
		'http://example.test/',
		'https://user:password@example.test/',
		'https://feedback.extenshi.io/test123',
	])('reports feedback configuration without returning the form address (%s)', (url) => {
		const preview = projectScaffold(project('chrome', ['popup'], url), {
			modules: ['feedback'],
			preview: true,
		})
		expect(preview).toMatchObject({
			template: { modules: [{ id: 'feedback', configured: url?.startsWith('https://feedback.') ?? false }] },
		})
		if (url) expect(JSON.stringify(preview)).not.toContain(url)
	})
	it('rejects interactive modules without a panel and keeps localization available', () => {
		const raw = project('firefox', ['content'])
		for (const id of templateModule.options.filter((m) => m !== 'localization'))
			expect(() => projectScaffold(raw, { modules: [id] })).toThrow(/surface/)
		expect(projectScaffold(raw, { modules: ['localization'] })).toMatchObject({ templates: ['content'] })
	})
	it('extends a customized vanilla starter and packages the new assets with its existing build', async () => {
		const raw = project('chrome', ['popup'], 'https://feedback.example.test/')
		const starter = projectScaffold(raw, { task: 'starter', framework: 'vanilla' }) as typeof raw
		const root = await mkdtemp(join(tmpdir(), 'existing-starter-'))
		try {
			for (const file of starter.files) {
				const target = join(root, file.path)
				await mkdir(dirname(target), { recursive: true })
				await writeFile(target, file.content, file.encoding)
			}
			const html = join(root, 'src/popup.html')
			const custom = (await readFile(html, 'utf8')).replace(
				'<body>',
				'<body><!-- <a id="feedback"> --><p>Owner content</p>',
			)
			await writeFile(html, custom)
			const input = moduleRequest.parse({
				browser: 'chrome',
				target: 'popup',
				modules: ['feedback', 'sync', 'subscription', 'localization', 'options'],
			})
			const { work } = planModules(root, input)
			expect(work.conflicts).toEqual([])
			expect(work.preview().some((f) => f.path === 'build.mjs')).toBe(true)
			work.commit()
			await promisify(execFile)(process.execPath, ['build.mjs'], { cwd: root })
			const built = await readFile(join(root, 'dist/src/popup.html'), 'utf8')
			expect(built).toContain('<p>Owner content</p>')
			expect(built.match(/extenshi.config.js/g)).toHaveLength(1)
			for (const name of [
				'feedback.js',
				'subscription.js',
				'sync.css',
				'sync.js',
				'messages.js',
				'options.html',
			])
				expect(existsSync(join(root, 'dist/extenshi-modules', name))).toBe(true)
			const again = planModules(root, input).work
			expect(again.conflicts).toEqual([])
			expect(again.preview()).toEqual([])
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})
	it('keeps the original call and basic preview equivalent', () => {
		const raw = project('chrome', ['popup'])
		expect(projectScaffold(raw, {})).toBe(raw)
		const preview = projectScaffold(raw, { preview: true }) as typeof raw
		expect(preview.files.map((f) => f.path)).toEqual(raw.files.map((f) => f.path))
	})
	it('keeps a second panel intact and separates project permissions from the example minimum', () => {
		const raw = project('chrome', ['popup', 'sidepanel'])
		const source = raw.files.find((f) => f.path === 'manifest.json')
		if (!source) throw new Error('Missing fixture manifest')
		source.content = JSON.stringify({
			...JSON.parse(source.content),
			permissions: ['sidePanel', 'storage'],
			optional_permissions: ['scripting', 'alarms'],
			optional_host_permissions: ['https://optional.test/*'],
			host_permissions: ['https://example.com/*'],
		})
		const full = projectScaffold(raw, { task: 'text-selection' }) as typeof raw & { template: unknown }
		expect(full.template).toMatchObject({
			minimumPermissions: ['sidePanel', 'activeTab', 'scripting'],
			addedPermissions: ['activeTab', 'scripting'],
			permissions: ['sidePanel', 'storage', 'activeTab', 'scripting'],
			hostPermissions: ['https://example.com/*'],
			optionalPermissions: ['alarms'],
			optionalHostPermissions: ['https://optional.test/*'],
		})
		expect(
			JSON.parse(full.files.find((f) => f.path === 'manifest.json')?.content ?? '').optional_permissions,
		).toEqual(['alarms'])
		expect(full.files.find((f) => f.path === 'src/sidepanel.html')).toEqual(
			raw.files.find((f) => f.path === 'src/sidepanel.html'),
		)
	})
	it.each(['text-selection', 'ai-assistant', 'declarative-net-request'] as Task[])(
		'refuses missing surfaces for %s without changing project types',
		(task) => {
			const raw = project('chrome', ['content'])
			expect(() => projectScaffold(raw, { task })).toThrow(/surface/)
			expect(() => projectScaffold(raw, { framework: 'react-ts' })).toThrow(/surface/)
			expect(projectScaffold(raw, { framework: 'vanilla' })).toMatchObject({ templates: ['content'] })
		},
	)
	it.each(['src/../file', '/tmp/file', 'C:\\temp', 'src/starter.js', 'package.json', 'SRC/POPUP.HTML'])(
		'rejects unsafe or conflicting path %s',
		(path) => {
			const raw = project('chrome', ['popup'])
			raw.files.push({ path, encoding: 'utf-8', role: 'package', content: '' })
			expect(() => projectScaffold(raw, { framework: 'vue-ts' })).toThrow(/conflicting path/)
		},
	)
})

// Opt in after building the CLI. This downloads starter dependencies and launches
// actual browsers. Use -t chrome, -t edge or -t firefox for a single target.
if (process.env.EXTENSHI_TEST_STARTERS === '1') {
	const withModules = process.env.EXTENSHI_TEST_MODULES === '1'
	const run = promisify(execFile)
	const cli = fileURLToPath(new URL('../../extenshi-cli/dist/cli.js', import.meta.url))
	it.each(matrix)(
		'packaged starter $browser / $framework / $task',
		async (options) => {
			const { browser, framework, task } = options
			const surface = examples[task].surface
			const types: ExtensionTemplateId[] = surface
				? [surface]
				: framework === 'vanilla' && !withModules
					? ['content', 'overlay']
					: ['popup', 'sidepanel', 'content', 'overlay']
			const raw = project(browser, types)
			const { files } = projectScaffold(
				raw,
				withModules ? { ...options, modules: templateModule.options } : options,
			) as typeof raw
			const cwd = await mkdtemp(join(tmpdir(), 'extenshi-starter-'))
			const env = { ...process.env, EXTENSHI_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1' }
			const target = ['--browser', browser, '--json']
			const binary = process.env[`${browser.toUpperCase()}_BIN`]
			const flags = binary ? [browser === 'firefox' ? '--firefox-bin' : '--browser-path', binary] : []
			try {
				for (const file of files) {
					const path = join(cwd, file.path)
					await mkdir(dirname(path), { recursive: true })
					await writeFile(path, file.content, file.encoding)
				}
				if (framework !== 'vanilla' || withModules)
					await run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, env })
				await run('npm', ['run', 'build'], { cwd, env })
				await run(process.execPath, [cli, 'package', 'dist', ...target], { cwd, env })
				for (const mode of ['smoke', 'run']) {
					const { stdout } = await run(
						process.execPath,
						[cli, 'test', mode, '.extenshi/packages/extenshi-packages.json', ...target, ...flags],
						{ cwd, env },
					).catch((error) => {
						throw new Error(error.stdout || error.message, { cause: error })
					})
					const report = JSON.parse(stdout)
					expect(report.status).toBe('passed')
					const checks = mode === 'smoke' ? report.checks : report.scenarios
					expect(checks.length).toBeGreaterThan(0)
					for (const check of checks) expect(check.status).toBe('passed')
				}
			} finally {
				await rm(cwd, { recursive: true, force: true })
			}
		},
		180_000,
	)
}
