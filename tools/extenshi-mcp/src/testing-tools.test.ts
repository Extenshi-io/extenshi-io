import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentEvidenceSchema } from '@extenshi/contracts'
import type { FastMCP } from 'fastmcp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadConfig } from './config.js'
import { ExtensionSessions } from './extension-sessions.js'
import { localTesting, type TestingApi, type TestingDeps } from './testing-tools.js'
import { parseToolPolicy } from './tool-profiles.js'
import { registerTools, type ToolDeps } from './tools.js'

vi.mock('./telemetry.js', async (original) => ({
	...(await original<typeof import('./telemetry.js')>()),
	captureEvent: vi.fn(),
	captureError: vi.fn(),
}))

interface Registered {
	name: string
	parameters: { parse: (args: unknown) => unknown }
	execute: (args: unknown, ctx: unknown) => Promise<string>
}

let root: string
let cwd: string
let controller: AbortController
const progress = vi.fn(async () => {})
const api = {
	packageExtension: vi.fn<TestingApi['packageExtension']>(),
	testExtension: vi.fn<TestingApi['testExtension']>(),
	getTestEnvironment: vi.fn<TestingApi['getTestEnvironment']>(),
}
const load = vi.fn(async (): Promise<TestingApi> => api)
const testingNames = [
	'plan_extension_modules',
	'apply_extension_modules',
	'preview_extension',
	'get_test_environment',
	'package_extension',
	'test_extension',
	'generate_regression_tests',
	'get_regression_history',
	'reproduce_release_regression',
	'propose_regression_fix',
	'verify_listing_claims',
	'start_extension_session',
	'inspect_extension',
	'interact_extension',
	'reload_extension',
	'assert_extension',
	'capture_extension',
	'get_extension_logs',
	'get_extension_diagnostics',
	'diagnose_extension_theme',
	'set_extension_overrides',
	'stop_extension_session',
]
function register(profiles?: string, oauth = false, testing?: TestingDeps, getBff?: ToolDeps['getBff']) {
	const tools = new Map<string, Registered>()
	const server = { addTool: (tool: Registered) => tools.set(tool.name, tool) } as unknown as FastMCP
	registerTools(server, {
		cfg: { bffUrl: '', docsUrl: '', scanUrl: '' },
		auth: oauth ? 'oauth' : 'api-key',
		capabilities: new Set(['read', 'docs']),
		getBff:
			getBff ??
			(() => {
				throw new Error('unexpected network')
			}),
		policy: parseToolPolicy(['--no-ship'], profiles),
		testing,
	})
	return tools
}
function call(name: string, args: unknown, allowedHosts: string[] = []) {
	const tool = register('develop', false, { cwd, allowedHosts, load, toolVersion: '0.44.0' }).get(name)
	if (!tool) throw new Error('Missing local tool')
	return tool.execute(tool.parameters.parse(args), { signal: controller.signal, reportProgress: progress })
}

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-local-'))
	cwd = path.join(root, 'project')
	fs.mkdirSync(path.join(cwd, 'build'), { recursive: true })
	fs.writeFileSync(path.join(cwd, 'extenshi.tests.json'), '{}')
	fs.writeFileSync(path.join(cwd, 'app.zip'), 'fixture')
	controller = new AbortController()
})
afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllEnvs()
	vi.resetAllMocks()
	fs.rmSync(root, { recursive: true, force: true })
})

describe('local testing', () => {
	it('requires local injection plus explicit opt-in, without resolving the optional peer during discovery', () => {
		const deps = { cwd, allowedHosts: [], load }
		for (const name of testingNames) {
			for (const profiles of ['develop', 'all', 'research,develop'])
				expect(register(profiles, false, deps).has(name)).toBe(true)
			for (const profiles of [undefined, 'release', 'security'])
				expect(register(profiles, false, deps).has(name)).toBe(false)
			expect(register('all', true, deps).has(name)).toBe(false)
			expect(register('develop').has(name)).toBe(false)
		}
		expect(load).not.toHaveBeenCalled()
	})
	it('keeps browser settings out of project .env while reading the API key', () => {
		vi.spyOn(process, 'cwd').mockReturnValue(cwd)
		for (const key of [
			'EXTENSHI_API_KEY',
			'EXTENSHI_MCP_TEST_HOSTS',
			'EXTENSHI_MCP_CAPTURE',
			'EXTENSHI_MCP_INTERACT',
			'EXTENSHI_MCP_STORAGE_KEYS',
			'EXTENSHI_MCP_OVERRIDE_KEYS',
			'EXTENSHI_MCP_TEST_ENDPOINTS',
			'EXTENSHI_MCP_TEST_PAGES',
			'FIREFOX_BIN',
			'EXTENSHI_ALLOW_PROJECT_PLAYWRIGHT',
			'EXTENSHI_TRUSTED_REPAIR_SOURCES',
			'EXTENSHI_MCP_REPAIR_PATCHES',
		])
			vi.stubEnv(key, undefined)
		fs.writeFileSync(
			path.join(cwd, '.env'),
			'EXTENSHI_API_KEY=project\nEXTENSHI_MCP_TEST_HOSTS=untrusted.test\nEXTENSHI_MCP_CAPTURE=1\nEXTENSHI_MCP_INTERACT=1\nEXTENSHI_MCP_STORAGE_KEYS=local:theme\nEXTENSHI_MCP_OVERRIDE_KEYS=local:theme\nEXTENSHI_MCP_TEST_ENDPOINTS={}\nEXTENSHI_MCP_TEST_PAGES={}\nFIREFOX_BIN=./bin\nEXTENSHI_ALLOW_PROJECT_PLAYWRIGHT=1\nEXTENSHI_TRUSTED_REPAIR_SOURCES=/old:/new\nEXTENSHI_MCP_REPAIR_PATCHES=1',
		)
		expect(loadConfig().apiKey).toBe('project')
		expect(localTesting(cwd).allowedHosts).toEqual([])
		expect(process.env.EXTENSHI_MCP_CAPTURE).toBeUndefined()
		expect(process.env.EXTENSHI_MCP_INTERACT).toBeUndefined()
		expect(process.env.EXTENSHI_MCP_STORAGE_KEYS).toBeUndefined()
		expect(process.env.EXTENSHI_MCP_OVERRIDE_KEYS).toBeUndefined()
		expect(process.env.EXTENSHI_MCP_TEST_ENDPOINTS).toBeUndefined()
		expect(process.env.EXTENSHI_MCP_TEST_PAGES).toBeUndefined()
		expect(process.env.FIREFOX_BIN).toBeUndefined()
		expect(process.env.EXTENSHI_TRUSTED_REPAIR_SOURCES).toBeUndefined()
		expect(process.env.EXTENSHI_MCP_REPAIR_PATCHES).toBeUndefined()
		expect(process.env.EXTENSHI_ALLOW_PROJECT_PLAYWRIGHT).toBeUndefined()
		vi.stubEnv('EXTENSHI_API_KEY', 'operator')
		expect(loadConfig().apiKey).toBe('operator')
	})
	it('reports missing build consent without running a fallback or leaking paths', async () => {
		const proposeRegressionFix = vi.fn()
		const prepareBundledRepair = vi.fn(async () => {
			throw Object.assign(new Error('EXTENSHI_TRUSTED_REPAIR_SOURCES=/private/one:/private/two'), {
				name: 'InvalidInputError',
			})
		})
		const tool = register(
			'develop',
			false,
			{ cwd, allowedHosts: [], load: async () => ({ ...api, prepareBundledRepair }) },
			() => ({ proposeRegressionFix }) as unknown as ReturnType<ToolDeps['getBff']>,
		).get('propose_regression_fix')
		if (!tool) throw new Error('Missing local tool')
		const scenarioPath = `.extenshi/regressions/${randomUUID()}/extenshi.tests.regression.json`
		const dir = path.dirname(path.join(cwd, scenarioPath))
		const args = tool.parameters.parse({
			projectId: randomUUID(),
			previousCommit: 'a'.repeat(40),
			baseCommit: 'b'.repeat(40),
			previousArtifactPath: 'old',
			artifactPath: 'new',
			previous: '1.0',
			version: '2.0',
			store: 'chrome',
			signalId: 'feedback.popup.blank',
			scenarioPath,
			build: { output: 'dist', versionFile: 'package.json' },
			edits: [{ path: 'src/ui.ts', find: 'off', replace: 'on' }],
		})
		const run = () => tool.execute(args, { signal: controller.signal, reportProgress: progress })
		await expect(run()).rejects.toThrow()
		expect(prepareBundledRepair).not.toHaveBeenCalled()
		fs.mkdirSync(dir, { recursive: true })
		const id = 'scn-00000001'
		fs.writeFileSync(
			path.join(cwd, scenarioPath),
			JSON.stringify({
				format: 'extenshi.tests',
				version: 1,
				provenance: { source: 'draft', generator: '@extenshi/cli 0.90.0 generate_regression_tests' },
				scenarios: [
					{
						id,
						title: 'Popup',
						open: 'popup',
						evidence: { source: 'manifest', quote: 'popup' },
						steps: [{ expectRendered: true }],
					},
				],
			}),
		)
		fs.writeFileSync(
			path.join(dir, 'summary.json'),
			JSON.stringify({
				status: 'drafted',
				scenarioPath,
				sha256: 'c'.repeat(64),
				links: [{ scenario: id, index: 1, source: 'feedback', check: 'page-render' }],
			}),
		)
		const result = run()
		await expect(result).rejects.toThrow(/owner must trust/)
		await expect(result).rejects.not.toThrow(/private/)
		expect(prepareBundledRepair).toHaveBeenCalledOnce()
		expect(proposeRegressionFix).not.toHaveBeenCalled()
		expect(api.testExtension).not.toHaveBeenCalled()
	})
	it('probes locally, forwards progress and honours cancellation', async () => {
		api.getTestEnvironment.mockImplementation(async ({ onProgress, signal }) => {
			expect(signal).toBe(controller.signal)
			onProgress('environment')
			return { cached: false }
		})
		expect(JSON.parse(await call('get_test_environment', { browser: 'edge' }))).toMatchObject({
			cached: false,
		})
		expect(progress).toHaveBeenCalledWith({ progress: 1, message: 'environment' })
		controller.abort()
		await expect(call('get_test_environment', { browser: 'edge' })).rejects.toThrow(/cancelled/)
		expect(api.getTestEnvironment).toHaveBeenCalledTimes(1)
	})
	it('uses a fresh local package tree, deduplicates targets and returns relative paths', async () => {
		api.packageExtension.mockResolvedValue({
			packages: [
				{
					browser: 'chrome',
					file: 'app.zip',
					version: '1',
					sha256: 'abc',
					bytes: 123,
					warnings: [],
					changes: [],
				},
			],
		})
		const result = JSON.parse(
			await call('package_extension', { dir: 'build', browsers: ['chrome', 'chrome'], outDir: 'candidate' }),
		)
		expect(api.packageExtension).toHaveBeenCalledWith(
			expect.objectContaining({
				dir: fs.realpathSync(path.join(cwd, 'build')),
				browsers: ['chrome'],
				outDir: '.extenshi/packages/candidate',
			}),
		)
		expect(result.manifest).toBe('.extenshi/packages/candidate/extenshi-packages.json')
		expect(result.packages[0].artifactPath).toBe('.extenshi/packages/candidate/app.zip')
		expect(() =>
			call('package_extension', { dir: 'build', browsers: ['chrome'], outDir: '../outside' }),
		).toThrow()
	})
	const smoke = { mode: 'smoke', browser: 'chromium', artifactPath: 'app.zip' }
	it('does not expose driver trust, downloads, host choices or workspace escapes as parameters', async () => {
		for (const extra of [
			{ allowedHosts: ['example.org'] },
			{ untrusted: false },
			{ browserPath: './bin' },
			{ download: true },
			{ out: '../outside' },
		]) {
			expect(() => call('test_extension', { ...smoke, ...extra })).toThrow()
		}
		fs.symlinkSync(root, path.join(cwd, 'escape'), 'dir')
		await expect(call('test_extension', { ...smoke, artifactPath: 'escape' })).rejects.toThrow(/workspace/)
		await expect(call('test_extension', { ...smoke, mode: 'run', scenarioPath: '../' })).rejects.toThrow(
			/workspace/,
		)
		await expect(call('test_extension', { ...smoke, sites: ['https://example.org'] })).rejects.toThrow(
			/operator/,
		)
		await expect(
			call('test_extension', { ...smoke, sites: ['https://user@example.org'] }, ['example.org']),
		).rejects.toThrow(/credentials/)
		expect(api.testExtension).not.toHaveBeenCalled()
	})
	it('records a smoke result locally and prepares installed metadata without contacting Dojo', async () => {
		const sha256 = createHash('sha256').update('fixture').digest('hex')
		api.testExtension.mockImplementation(async ({ out }) => {
			const report = {
				browser: 'chromium',
				status: 'passed' as const,
				sha256,
				engine: { browserVersion: '156.0' },
				checks: [],
				limits: [],
			}
			fs.mkdirSync(path.join(cwd, out), { recursive: true })
			fs.writeFileSync(path.join(cwd, out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
			return report
		})
		const result = JSON.parse(await call('test_extension', smoke))
		expect(result.buildMap).toMatchObject({ step: 'build', recorded: true })
		const proposal = agentEvidenceSchema.parse({ ...result.dojo.metadata, projectId: randomUUID() })
		expect(proposal).toMatchObject({
			kind: 'installed',
			artifactDigest: sha256,
			inputDigest: sha256,
			browser: 'chrome',
			provenance: { source: 'agent' },
		})
		expect(proposal.attachments).toBeUndefined()
		expect(result.dojo.tool).toBe('record_project_evidence')
		expect(result.dojo.requires).toContain('consent')
	})
	it('requires CLI support and operator-approved hosts for Firefox smoke sites', async () => {
		const args = { ...smoke, browser: 'firefox', sites: ['https://example.org/p'] }
		await expect(call('test_extension', args, ['example.org'])).rejects.toThrow(/0.76.0/)
		load.mockResolvedValueOnce({ ...api, supportsFirefoxSites: true })
		await expect(call('test_extension', args)).rejects.toThrow(/operator/)
		expect(api.testExtension).not.toHaveBeenCalled()
		load.mockResolvedValueOnce({ ...api, supportsFirefoxSites: true })
		api.testExtension.mockResolvedValue({
			status: 'passed',
			browser: 'firefox',
			sha256: 'abc',
			engine: {},
			checks: [
				{ name: 'MAIN scripts inject on https://example.org/p', status: 'passed', detail: 'private.js' },
				{ name: 'content styles inject on https://example.org/p', status: 'skipped', detail: 'private.css' },
			],
			limits: [],
		})
		const summary = JSON.parse(await call('test_extension', args, ['example.org']))
		expect(summary.checks).toEqual([
			{ name: 'MAIN scripts inject on [site]', status: 'passed' },
			{ name: 'content styles inject on [site]', status: 'skipped' },
		])
		expect(api.testExtension).toHaveBeenCalledWith(
			expect.objectContaining({ browser: 'firefox', sites: args.sites, allowedHosts: ['example.org'] }),
		)
	})
	it('keeps sensitive observations local and bounds the failed-check summary', async () => {
		api.testExtension.mockResolvedValue({
			status: 'failed',
			sha256: 'abc',
			browser: 'chromium',
			engine: { browserVersion: '156' },
			limits: [],
			checks: Array.from({ length: 42 }, () => ({
				name: 'inject on https://example.org/?private',
				status: 'failed',
				detail: 'private',
			})),
		})
		const text = await call('test_extension', { ...smoke, sites: ['https://example.org'] }, ['example.org'])
		expect(text).not.toContain('private')
		const result = JSON.parse(text)
		expect(result.checks).toHaveLength(24)
		expect(result.total).toBe(42)
		expect(result.report).toMatch(/^\.extenshi\/test-results\/[^/]+\/report\.json$/)
		expect(api.testExtension).toHaveBeenCalledWith(
			expect.objectContaining({ allowedHosts: ['example.org'], signal: controller.signal }),
		)
	})
	it('keeps Firefox input under operator control for scenario files', async () => {
		const args = { ...smoke, mode: 'run', browser: 'firefox' }
		expect(() => call('test_extension', { ...args, allowInteractions: true })).toThrow(/allowInteractions/)
		api.testExtension.mockRejectedValue(new Error('stop after dispatch'))
		await expect(call('test_extension', args)).rejects.toThrow()
		expect(api.testExtension).toHaveBeenCalledWith(expect.objectContaining({ allowInteractions: false }))
	})
	it('highlights a failed step even when another scenario was skipped first', async () => {
		api.testExtension.mockResolvedValue({
			status: 'failed',
			browser: 'chromium',
			sha256: 'abc',
			limits: [],
			preflight: [],
			setup: [],
			artifacts: [{ kind: 'failure', path: 'x/failure.png' }],
			scenarios: [
				{ id: 'ignored', status: 'skipped', steps: [], reason: 'not selected' },
				{
					id: 'popup',
					status: 'failed',
					steps: [
						{
							index: 2,
							status: 'failed',
							type: 'expectText',
							detail: 'private page text',
							observed: { text: 'private' },
						},
					],
				},
			],
		} as Awaited<ReturnType<TestingApi['testExtension']>>)
		const text = await call('test_extension', { ...smoke, mode: 'run' })
		expect(text).not.toContain('private')
		const result = JSON.parse(text)
		expect(result.firstDifference).toMatchObject({ scenario: 'popup', step: 2, type: 'expectText' })
		expect(result.unpassed[0].reason).toBe('not selected')
		expect(result.artifacts[0].path).toBe(path.posix.join(path.posix.dirname(result.report), 'x/failure.png'))
	})
})

it('confines theme measurement to the workspace and requires a compatible CLI', async () => {
	const name = 'diagnose_extension_theme'
	const args = { browser: 'chromium', artifactPath: 'build' }
	for (const extra of [
		{ url: 'file:///etc' },
		{ script: 'x' },
		{ colors: {} },
		{ allowedHosts: ['any'] },
		{ browserPath: 'x' },
		{ profile: 'real' },
	])
		expect(() => call(name, { ...args, ...extra })).toThrow()
	await expect(call(name, args)).rejects.toThrow(/0.72.0/)
	expect(JSON.parse(await call(name, { ...args, browser: 'firefox' }))).toMatchObject({
		status: 'unsupported',
	})
	const diagnoseExtensionTheme = vi.fn().mockResolvedValue({ status: 'measured' })
	const tool = register('develop', false, {
		cwd,
		allowedHosts: [],
		load: async () => ({ ...api, diagnoseExtensionTheme }),
	}).get(name)
	if (!tool) throw new Error('Missing theme diagnostics')
	const ctx = { signal: controller.signal }
	await expect(tool.execute({ ...args, artifactPath: '..' }, ctx)).rejects.toThrow(/workspace/)
	expect(diagnoseExtensionTheme).not.toHaveBeenCalled()
	expect(JSON.parse(await tool.execute(args, ctx))).toMatchObject({
		status: 'measured',
		_notice: expect.any(String),
	})
	expect(diagnoseExtensionTheme).toHaveBeenCalledWith(
		expect.objectContaining({
			artifactPath: fs.realpathSync(path.join(cwd, 'build')),
			browser: 'chromium',
			signal: controller.signal,
		}),
	)
})

it('accepts a trusted local artifact only, with no arbitrary browser flags, navigation or scripts', async () => {
	const args = { browser: 'chromium', artifactPath: 'build' }
	for (const extra of [
		{ url: 'file:///etc' },
		{ init: 'code' },
		{ profile: 'real' },
		{ allowedHosts: ['any'] },
		{ browserPath: 'x' },
	])
		expect(() => call('start_extension_session', { ...args, ...extra })).toThrow()
	await expect(call('start_extension_session', args)).rejects.toThrow(/0.65.0/)
	expect(JSON.parse(await call('start_extension_session', { ...args, browser: 'firefox' })).status).toBe(
		'unsupported',
	)
	const launch = vi.fn()
	const start = register('develop', false, {
		cwd,
		allowedHosts: [],
		load: async () => ({ ...api, startExtensionSession: launch }),
	}).get('start_extension_session')
	if (!start) throw new Error('Missing start_extension_session')
	await expect(start.execute({ ...args, artifactPath: '..' }, { signal: controller.signal })).rejects.toThrow(
		/workspace/,
	)
	expect(launch).not.toHaveBeenCalled()
})

it('keeps Firefox read-only on a CLI without interactive support', async () => {
	const sessions = new ExtensionSessions({ interact: true, capture: true })
	const close = vi.fn(async () => {})
	const startExtensionSession = vi.fn(async () => ({
		browser: 'firefox',
		browserVersion: '162',
		sha256: 'abc',
		close,
		inspect: async () => ({ pages: [] }),
		assert: async () => ({ status: 'passed' }),
	}))
	const tools = register('develop', false, {
		cwd,
		allowedHosts: [],
		sessions,
		load: async () => ({
			...api,
			supportsFirefoxSessions: true,
			sessionSurfaces: ['popup', 'options', 'both'],
			startExtensionSession,
		}),
	})
	const run = async (name: string, args: unknown) => {
		const tool = tools.get(name)
		if (!tool) throw new Error(name)
		return JSON.parse(
			await tool.execute(tool.parameters.parse(args), {
				signal: controller.signal,
				reportProgress: progress,
			}),
		)
	}
	const launch = { browser: 'firefox', artifactPath: 'build' }
	for (const opt of [{ surface: 'both' }, { autoReload: true }])
		expect(await run('start_extension_session', { ...launch, ...opt })).toMatchObject({
			status: 'unsupported',
			actions: [],
		})
	expect(startExtensionSession).not.toHaveBeenCalled()
	const { sessionId, actions } = await run('start_extension_session', {
		...launch,
		channel: 'esr',
		surface: 'options',
	})
	expect(startExtensionSession).toHaveBeenCalledWith(
		expect.objectContaining({
			browser: 'firefox',
			channel: 'esr',
			surface: 'options',
			allowInteractions: false,
		}),
	)
	expect(actions).toEqual(['inspect_extension', 'assert_extension', 'stop_extension_session'])
	for (const [name, args] of Object.entries({
		interact_extension: { action: { kind: 'open', surface: 'popup' } },
		get_extension_logs: {},
		reload_extension: {},
		get_extension_diagnostics: {},
		capture_extension: { pageId: 'p1' },
		set_extension_overrides: { action: { kind: 'reset' } },
	}))
		expect(await run(name, { sessionId, ...args })).toMatchObject({
			browser: 'firefox',
			status: 'unsupported',
		})
	expect(await run('inspect_extension', { sessionId })).toMatchObject({ pages: [] })
	expect(
		await run('assert_extension', { sessionId, pageId: 'p1', check: { kind: 'expectText', text: 'ready' } }),
	).toMatchObject({ status: 'passed' })
	await run('stop_extension_session', { sessionId })
	expect(close).toHaveBeenCalledOnce()
})

it('requires both operator permission and a capable driver for Firefox actions', async () => {
	for (const allowed of [false, true]) {
		const sessions = new ExtensionSessions({
			interact: allowed,
			capture: true,
			pages: new Map([['fixture', 'https://fixture.test/page']]),
			endpoints: new Map([['api', 'https://fixture.test/api']]),
		})
		const openSite = vi.fn(async () => ({ status: 'passed' }))
		const interact = vi.fn(async () => ({ status: 'passed' }))
		const launch = vi.fn(async ({ allowInteractions }: { allowInteractions: boolean }) => ({
			browser: 'firefox',
			browserVersion: '162',
			sha256: 'abc',
			close: async () => {},
			inspect: async () => ({ pages: [] }),
			openSite,
			interact: allowInteractions ? interact : undefined,
		}))
		const tools = register('develop', false, {
			cwd,
			allowedHosts: [],
			sessions,
			load: async () => ({
				...api,
				supportsFirefoxSessions: true,
				supportsFirefoxInteractions: true,
				sessionSurfaces: ['both'],
				startExtensionSession: launch,
			}),
		})
		const run = async (name: string, args: unknown) => {
			const tool = tools.get(name)
			if (!tool) throw new Error(name)
			return JSON.parse(
				await tool.execute(tool.parameters.parse(args), {
					signal: controller.signal,
					reportProgress: progress,
				}),
			)
		}
		const args = { browser: 'firefox', artifactPath: 'build' }
		for (const extra of [
			{ allowInteractions: true },
			{ script: 'private' },
			{ url: 'moz-extension://other/p.html' },
		])
			await expect(run('start_extension_session', { ...args, ...extra })).rejects.toThrow()
		const both = await run('start_extension_session', { ...args, surface: 'both' })
		if (!allowed) expect(both.status).toBe('unsupported')
		const { sessionId, actions, testPages } = allowed ? both : await run('start_extension_session', args)
		expect(testPages).toEqual(allowed ? ['fixture'] : undefined)
		expect(launch).toHaveBeenCalledWith(expect.objectContaining({ allowInteractions: allowed }))
		expect(actions.includes('interact_extension')).toBe(allowed)
		const action = { kind: 'open', surface: 'options' }
		expect((await run('interact_extension', { sessionId, action })).status).toBe(
			allowed ? 'passed' : 'unsupported',
		)
		expect((await run('reload_extension', { sessionId })).status).toBe('unsupported')
		expect(
			(
				await run('interact_extension', {
					sessionId,
					action: { kind: 'select', pageId: 'p1', elementId: 'e0123456789abcdef-1', index: 0 },
				})
			).status,
		).toBe(allowed ? 'passed' : 'unsupported')
		expect(interact).toHaveBeenCalledTimes(allowed ? 2 : 0)
		const visit = (alias: string) =>
			run('interact_extension', { sessionId, action: { kind: 'openSite', alias } })
		await expect(visit('https://fixture.test/page')).rejects.toThrow()
		if (allowed) await expect(visit('api')).rejects.toThrow(/TEST_PAGES/)
		expect((await visit('fixture')).status).toBe(allowed ? 'passed' : 'unsupported')
		expect(openSite).toHaveBeenCalledTimes(allowed ? 1 : 0)
		if (allowed) expect(openSite).toHaveBeenCalledWith('https://fixture.test/page')
		await sessions.shutdown()
	}
})
it('rejects model overrides of capture permission, paths and script content', async () => {
	const sessionId = randomUUID()
	for (const extra of [
		{ path: 'out.png' },
		{ allowCapture: true },
		{ script: 'private' },
		{ url: 'https://example.test' },
		{ pageId: '../../' },
	])
		expect(() => call('capture_extension', { sessionId, pageId: 'p1', ...extra })).toThrow()
	await expect(call('capture_extension', { sessionId, pageId: 'p1' })).rejects.toThrow(/operator/)
	for (const cursor of [-1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1])
		expect(() => call('get_extension_logs', { sessionId, cursor })).toThrow()
	await expect(
		call('start_extension_session', { artifactPath: 'build', browser: 'edge', surface: 'both' }),
	).rejects.toThrow(/0.66.0/)
})

it('accepts only typed session checks and actions, with permission outside tool input', async () => {
	const sessionId = randomUUID()
	const pageId = 'p1'
	const elementId = 'e0123456789abcdef-1'
	const click = { kind: 'click', pageId, elementId }
	for (const action of [
		{ ...click, selector: '#save' },
		{ ...click, allowInteractions: true },
		{ kind: 'open', surface: 'https://example.org' },
		{ kind: 'wait', pageId, ms: 6000 },
		{ kind: 'fill', pageId, elementId, text: 'a'.repeat(513) },
		{ kind: 'eval', code: 'x' },
	])
		expect(() => call('interact_extension', { sessionId, action })).toThrow()
	for (const check of [
		{ kind: 'expectText', text: '  ' },
		{ kind: 'expectText', text: 'ok', in: 'body' },
		{ kind: 'expectStorage', key: 'token' },
	])
		expect(() => call('assert_extension', { sessionId, pageId, check })).toThrow()
	expect(() =>
		call('start_extension_session', { browser: 'edge', artifactPath: 'build', allowInteractions: true }),
	).toThrow()
	await expect(call('interact_extension', { sessionId, action: click })).rejects.toThrow(/operator/)
})

it('binds reload to the original build and limits the wait', async () => {
	const sessionId = randomUUID()
	for (const extra of [
		{ artifactPath: 'other.zip' },
		{ dir: 'other' },
		{ url: 'https://example.org' },
		{ allowInteractions: true },
		{ watch: true },
		{ waitMs: 499 },
		{ waitMs: 10001 },
		{ waitMs: 500.5 },
	]) {
		expect(() => call('reload_extension', { sessionId, ...extra })).toThrow()
	}
	await expect(call('reload_extension', { sessionId, waitMs: 500 })).rejects.toThrow(/operator/)
})

it('gates automatic reload before launch and refuses plugin configuration from tool input', async () => {
	const args = { browser: 'edge', artifactPath: 'build', autoReload: true }
	for (const extra of [
		{ autoReload: 'yes' },
		{ command: 'build' },
		{ noticePath: 'file' },
		{ url: 'http://localhost' },
	])
		expect(() => call('start_extension_session', { ...args, ...extra })).toThrow()
	await expect(call('start_extension_session', args)).rejects.toThrow(/EXTENSHI_MCP_INTERACT/)
	const tool = register('develop', false, {
		cwd,
		allowedHosts: [],
		load,
		sessions: new ExtensionSessions({ interact: true }),
	}).get('start_extension_session')
	if (!tool) throw new Error('Missing start tool')
	await expect(
		tool.execute(tool.parameters.parse(args), { signal: controller.signal, reportProgress: progress }),
	).rejects.toThrow(/0\.69/)
})

it('accepts only exact storage selectors and bounded read-only diagnostics', () => {
	const sessionId = randomUUID()
	for (const extra of [
		{ storageKeys: [] },
		{ storageKeys: ['theme'] },
		{ storageKeys: ['local:*'] },
		{ storageKeys: ['local:'] },
		{ storageKeys: ['managed:theme'] },
		{ storageKeys: ['local:theme:secret'] },
		{ storageKeys: Array(11).fill('local:theme') },
		{ allowedKeys: ['local:theme'] },
		{ script: 'private' },
		{ headers: true },
		{ url: 'https://example.test' },
		{ set: { theme: 'dark' } },
	])
		expect(() => call('get_extension_diagnostics', { sessionId, ...extra })).toThrow()
})

it('bounds temporary changes and forbids raw URLs, scripts, response data or permission overrides', () => {
	const sessionId = randomUUID()
	const setting = { selector: 'local:theme', value: 'dark' }
	const network = { endpoint: 'api', effect: 'http', status: 503 }
	for (const args of [
		{},
		{ ttlMs: 999, network },
		{ ttlMs: 120001, network },
		{ storage: [] },
		{ storage: Array(11).fill(setting) },
		{ storage: [{ ...setting, value: { secret: 'value' } }] },
		{ storage: [{ ...setting, selector: 'local:*' }] },
		{ storage: [{ ...setting, value: 'https://example.test/' }] },
		{ storage: [setting], overrideKeys: ['local:theme'] },
		...[
			{ status: 200 },
			{ status: 600 },
			{ endpoint: 'https://example.test/' },
			{ url: 'http://localhost' },
			{ script: 'test' },
			{ headers: {} },
			{ body: 'data' },
			{ delayMs: 5001 },
			{ delayMs: -1 },
		].map((extra) => ({ network: { ...network, ...extra } })),
		{ network: { endpoint: 'api', effect: 'delay' } },
		{ network: { endpoint: 'api', effect: 'abort', status: 500 } },
		{ kind: 'reset', storage: [setting] },
	])
		expect(() => call('set_extension_overrides', { sessionId, action: { kind: 'apply', ...args } })).toThrow()
})

describe('generate_regression_tests', () => {
	const name = 'generate_regression_tests'
	const forms = {
		projectId: randomUUID(),
		version: '1.0',
		feedbackFormId: randomUUID(),
		uninstallFormId: randomUUID(),
	}
	const generateRegressionTests = vi.fn<NonNullable<TestingApi['generateRegressionTests']>>()
	const listFeedbackResponses = vi.fn()
	const listUninstallResponses = vi.fn()
	function draft(args: Record<string, unknown>, profiles = 'develop,growth') {
		const tool = register(
			profiles,
			false,
			{ cwd, allowedHosts: [], load: async () => ({ ...api, generateRegressionTests }) },
			() => ({ listFeedbackResponses, listUninstallResponses }) as unknown as ReturnType<ToolDeps['getBff']>,
		).get(name)
		if (!tool) throw new Error('Missing regression tool')
		return tool.execute(tool.parameters.parse({ artifactPath: 'app.zip', ...args }), {
			signal: controller.signal,
			reportProgress: progress,
		})
	}
	beforeEach(() => {
		fs.mkdirSync(path.join(cwd, '.extenshi'))
		fs.writeFileSync(path.join(cwd, '.extenshi/project.json'), JSON.stringify({ projectId: forms.projectId }))
		generateRegressionTests.mockResolvedValue({ count: 1 })
	})
	it('rechecks version and strips response metadata before drafting', async () => {
		listFeedbackResponses.mockResolvedValue({
			responses: [
				{
					source: 'popup',
					extVersion: '1.0',
					comment: 'Blank',
					contactEmail: 'private',
					site: 'private',
					id: 'private',
					followupText: 'a@private.com https://private.test',
				},
				{ extVersion: '1.1', comment: 'private' },
				{ comment: 'private' },
			],
		})
		listUninstallResponses.mockResolvedValue({
			responses: [{ extVersion: '1.0', followupText: 'Save does nothing', contactEmail: 'private' }],
		})
		const response = await draft({ forms, complaints: ['Settings crash'] })
		expect(listFeedbackResponses).toHaveBeenCalledWith({
			projectId: forms.projectId,
			formId: forms.feedbackFormId,
			version: '1.0',
			take: 20,
		})
		expect(listUninstallResponses).toHaveBeenCalledWith({
			projectId: forms.projectId,
			formId: forms.uninstallFormId,
			version: '1.0',
			take: 20,
		})
		const [op] = generateRegressionTests.mock.calls[0]
		expect(op.complaints).toEqual([
			{ source: 'complaint', text: 'Settings crash' },
			{ source: 'feedback', surface: 'popup', version: '1.0', text: 'Blank' },
			{ source: 'uninstall', version: '1.0', text: 'Save does nothing' },
		])
		expect(op.out).toMatch(/^\.extenshi\/regressions\//)
		expect(op).not.toHaveProperty('forms')
		expect(response).not.toMatch(/private|Blank|Save/)
	})
	it('checks workspace and policy before any reads and fails closed on upstream errors', async () => {
		await expect(draft({ forms }, 'develop')).rejects.toThrow(/growth/)
		await expect(draft({ forms: { ...forms, projectId: randomUUID() } })).rejects.toThrow(/bound/)
		await expect(draft({ forms, reviewsPath: '../absent' })).rejects.toThrow(/workspace/)
		await expect(draft({ forms, probeLabels: ['Save'] })).rejects.toThrow(/INTERACT/)
		expect(listFeedbackResponses).not.toHaveBeenCalled()
		listFeedbackResponses.mockRejectedValue(new Error('private'))
		await expect(draft({ forms })).rejects.toThrow(/project.read/)
		expect(listUninstallResponses).not.toHaveBeenCalled()
		expect(generateRegressionTests).not.toHaveBeenCalled()
	})
	it('reads history without loading the CLI and rejects unrelated paths', async () => {
		await expect(call('get_regression_history', { scenarioPath: 'extenshi.tests.json' })).rejects.toThrow(
			/unchanged generated draft/,
		)
		expect(load).not.toHaveBeenCalled()
	})
	it('works without an account and reports a missing peer method', async () => {
		await expect(call(name, { artifactPath: 'build', complaints: ['popup blank'] })).rejects.toThrow(/0.79.0/)
		await expect(draft({})).rejects.toThrow(/Provide/)
		await draft({ complaints: ['popup blank'], inventory: false }, 'develop')
		expect(listFeedbackResponses).not.toHaveBeenCalled()
		expect(generateRegressionTests).toHaveBeenCalledWith(
			expect.objectContaining({ browser: 'chromium', inventory: false, allowInteractions: false }),
		)
	})
})

describe('verify_listing_claims', () => {
	const name = 'verify_listing_claims'
	const args = { artifactPath: 'build', description: 'Works offline' }
	const verify = vi.fn<NonNullable<TestingApi['verifyListingClaims']>>()
	function check(extra: Record<string, unknown> = {}) {
		const tool = register('develop', false, {
			cwd,
			allowedHosts: [],
			load: async () => ({ ...api, verifyListingClaims: verify }),
		}).get(name)
		if (!tool) throw new Error('Missing listing tool')
		return tool.execute(tool.parameters.parse({ ...args, ...extra }), {
			signal: controller.signal,
			reportProgress: progress,
		})
	}
	it('checks operator approval, peer version and path confinement before browser access', async () => {
		await expect(call(name, args)).rejects.toThrow(/0.80.0/)
		await expect(check({ setting: { control: 'Enable', expectedText: 'Enabled' } })).rejects.toThrow(
			/INTERACT/,
		)
		await expect(check({ themeControl: 'Dark' })).rejects.toThrow(/INTERACT/)
		await expect(check({ listingPath: 'listing.json' })).rejects.toThrow(/Choose/)
		await expect(check({ description: undefined, listingPath: '../' })).rejects.toThrow(/workspace/)
		expect(verify).not.toHaveBeenCalled()
	})
	it('records a verified report on the appropriate steps, without recording listing text or completing tasks', async () => {
		verify.mockImplementation(async (op) => {
			const data = {
				sha256: 'a'.repeat(64),
				listing: { sha256: 'b'.repeat(64) },
				claims: [{ status: 'different' }],
				observations: op.observe ? [{}] : [],
			}
			fs.mkdirSync(path.join(cwd, op.out), { recursive: true })
			fs.writeFileSync(path.join(cwd, op.out, 'report.json'), `${JSON.stringify(data, null, 2)}\n`)
			return data
		})
		const result = JSON.parse(await check())
		expect(result.buildMap).toMatchObject({ recorded: true, steps: ['matrix', 'listing'] })
		expect(JSON.parse(await check({ observe: false })).buildMap.steps).toEqual(['listing'])
		const raw = fs.readFileSync(path.join(cwd, '.extenshi/build-map.json'), 'utf8')
		expect(raw).not.toContain('Works offline')
		const m = JSON.parse(raw)
		expect(m.evidence.matrix).toHaveLength(1)
		expect(m.evidence.listing).toHaveLength(2)
		expect(m.evidence.matrix[0].where[0]).toEqual({ file: result.report, sha256: result.buildMap.reportHash })
		expect(m.evidence.matrix[0]).not.toHaveProperty('task')
	})
	it('keeps observations available but refuses to record a changed report', async () => {
		verify.mockImplementation(async (op) => {
			fs.mkdirSync(path.join(cwd, op.out), { recursive: true })
			fs.writeFileSync(path.join(cwd, op.out, 'report.json'), 'changed')
			return { sha256: 'a'.repeat(64), listing: { sha256: 'b'.repeat(64) }, claims: [], observations: [] }
		})
		expect(JSON.parse(await check()).buildMap.recorded).toBe(false)
		expect(fs.existsSync(path.join(cwd, '.extenshi/build-map.json'))).toBe(false)
	})
})
