import { createRequire } from 'node:module'
import { type FastMCP, FastMCPSession, type FastMCPSessionAuth, type Tool } from 'fastmcp'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { buildMapApp, registerBuildMapApp } from './build-map-app.js'
import { buildMapAgent } from './build-map-tools.js'
import { attachBuildMapApps, BUILD_MAP_APP_TOOLS, MCP_APP_MIME, MCP_APPS_EXTENSION } from './build-map-ui.js'
import { listSkills, registerSkills, SKILL_NAMES } from './skills.js'
import { explicitDevelop, parseToolPolicy, type ToolPolicy, toolAllowed } from './tool-profiles.js'
import { type Capability, getServerInstructions, registerTools } from './tools.js'

// FastMCP owns the SDK dependency in the standalone package.
const require = createRequire(import.meta.url)
const fromFastMcp = createRequire(require.resolve('fastmcp'))
const { Client } = fromFastMcp('@modelcontextprotocol/sdk/client/index.js')
const { InMemoryTransport } = fromFastMcp('@modelcontextprotocol/sdk/inMemory.js')

vi.mock('./telemetry.js', async (original) => ({
	...(await original<typeof import('./telemetry.js')>()),
	captureEvent: vi.fn(),
	captureError: vi.fn(),
}))

const all = 'develop,security,research,growth,release,monetization'
const local = new Set<Capability>(['read', 'docs', 'scan', 'publish'])
const remote = new Set<Capability>(['read', 'docs'])

function registry(policy?: ToolPolicy, oauth = false, key?: string) {
	const tools: Tool<FastMCPSessionAuth>[] = []
	const server = { addTool: (tool: Tool<FastMCPSessionAuth>) => tools.push(tool) } as unknown as FastMCP
	const capabilities = oauth ? remote : local
	const auth = oauth ? 'oauth' : 'api-key'
	registerTools(server, {
		auth,
		policy,
		capabilities,
		cfg: { bffUrl: '', scanUrl: '', docsUrl: '' },
		getApiKey: () => key,
		getBff: () =>
			({
				connectionDiagnostics: async () => ({ connected: true }),
				getApiCallerBalance: async () => ({ balance: 3 }),
			}) as never,
		...(oauth ? {} : { buildMap: buildMapAgent() }),
	})
	return {
		server,
		tools,
		names: tools.map((tool) => tool.name),
		instructions: getServerInstructions(capabilities, auth, policy),
	}
}

describe('tool profiles', () => {
	it('combines profiles, accepts env defaults and gives CLI arguments precedence', () => {
		const policy = parseToolPolicy(['--profiles', 'develop, security,develop', '--no-ship'], 'all')
		expect(policy).toEqual({ profiles: new Set(['develop', 'security']), noShip: true })
		expect(parseToolPolicy(['--no-ship'], 'research').profiles).toEqual(new Set(['research']))
		expect(parseToolPolicy(['--profiles=research'], 'invalid').profiles).toEqual(new Set(['research']))
		expect(() => parseToolPolicy(['--profiles=research', '--profiles=all'])).toThrow('once')
		expect(() => parseToolPolicy(['--no-ship=false'])).toThrow('Unknown option')
	})
	it.each(['', 'all,', 'constructor', 'typo', 'research,,develop'])(
		'rejects invalid input %j with choices',
		(input) => {
			expect(() => parseToolPolicy([], input)).toThrow(
				/research.*security.*develop.*release.*growth.*monetization.*all/,
			)
		},
	)
	it('covers the entire legacy registry and skill catalog, without duplicates', () => {
		const legacy = registry().names
		const combined = parseToolPolicy([], all)
		expect(legacy).toHaveLength(110)
		expect(
			registry(combined).names.filter(
				(n) =>
					![
						'plan_extension_mvp',
						'get_store_release_status',
						'monitor_release',
						'prepare_store_submission',
						'reconcile_store_submission',
						'manage_store_rollout',
						'get_custom_html',
						'upload_custom_html',
						'publish_custom_homepage',
						'publish_custom_welcome_page',
						'restore_page_builder',
					].includes(n),
			),
		).toEqual(legacy)
		expect(registry(parseToolPolicy([], 'all')).names).toEqual(registry(combined).names)
		expect(registry(combined).names).toContain('plan_extension_mvp')
		expect(new Set(legacy).size).toBe(legacy.length)
		expect(listSkills(combined).skills.map((skill) => skill.frontmatter.name)).toEqual(SKILL_NAMES)
	})
	it('reserves browser tools for explicit develop or all', () => {
		for (const profiles of [undefined, 'security', 'develop', 'develop,research', 'all']) {
			const policy = parseToolPolicy([], profiles)
			expect(explicitDevelop(policy)).toBe(profiles !== undefined && profiles !== 'security')
			expect(toolAllowed('test_extension', policy)).toBe(explicitDevelop(policy))
		}
	})
	it.each(all.split(','))(
		'aligns the %s guide, diagnostics and server instructions with the registry',
		async (profile) => {
			const policy = parseToolPolicy([], profile)
			const { tools, names, instructions } = registry(policy)
			expect(registry(policy, false, 'ek_example').names).toEqual(names)
			expect(names).toEqual(
				expect.arrayContaining([
					'get_credit_balance',
					'connection_diagnostics',
					'get_skill',
					'search_docs',
					'get_development_guide',
				]),
			)
			for (const name of registry().names) if (!names.includes(name)) expect(instructions).not.toContain(name)
			const call = async (name: string, args = {}) => {
				const tool = tools.find((tool) => tool.name === name)
				if (!tool) throw new Error(`Missing tool ${name}`)
				return JSON.parse((await tool.execute(args as never, {} as never)) as string)
			}
			expect((await call('get_development_guide')).toolNames).toEqual(names)
			const guide = await call('get_development_guide', { sections: ['all'] })
			expect(
				guide.workflow
					.flatMap((stage: { relatedTools: string[] }) => stage.relatedTools)
					.every((name: string) => names.includes(name)),
			).toBe(true)
			expect(guide.buildMap !== undefined).toBe(profile === 'develop')
			expect((await call('connection_diagnostics')).registeredTools).toEqual(names)
		},
	)
	it('never widens OAuth capabilities or bypasses build shipment restrictions', () => {
		const oauth = registry(parseToolPolicy([], 'develop,security,release'), true)
		expect(oauth.names).toContain('get_release_readiness')
		expect(oauth.names).not.toContain('publish_extension')
		expect(oauth.names).not.toContain('get_store_release_status')
		expect(oauth.instructions).not.toContain('get_store_release_status')
		const release = registry(parseToolPolicy(['--profiles=release', '--no-ship']))
		expect(release.names).toContain('get_store_release_status')
		expect(release.names).toContain('monitor_release')
		expect(oauth.names).not.toContain('monitor_release')
		expect(release.names).toContain('prepare_store_submission')
		expect(release.names).toContain('reconcile_store_submission')
		expect(oauth.names).not.toContain('reconcile_store_submission')
		expect(registry(parseToolPolicy(['--profiles=develop'])).names).not.toContain(
			'reconcile_store_submission',
			'manage_store_rollout',
		)
		expect(oauth.names).not.toContain('prepare_store_submission')
		expect(registry(parseToolPolicy(['--profiles=develop'])).names).not.toContain('prepare_store_submission')
		expect(release.names).not.toContain('publish_extension')
		expect(release.names).not.toContain('manage_store_rollout')
		expect(oauth.names).not.toContain('manage_store_rollout')
		expect(registry(parseToolPolicy(['--profiles=release'])).names).toContain('manage_store_rollout')
		expect(release.instructions).toContain('get_store_release_status')
		expect(registry(parseToolPolicy(['--profiles=develop'])).names).not.toContain('get_store_release_status')
		expect(oauth.names).not.toContain('scan_extension')
		expect(oauth.names).not.toContain('show_build_map')
		expect(oauth.instructions).not.toContain('API key')
		const safe = parseToolPolicy(['--no-ship'])
		expect(registry(safe).names).toEqual(registry().names.filter((name) => name !== 'publish_extension'))
		expect(registry(safe).instructions).not.toContain('publish_extension')
		expect(registry(safe).instructions.length).toBeLessThanOrEqual(1900)
		expect(listSkills(safe).skills.map((entry) => entry.frontmatter.name)).not.toContain('extension-release')
	})
})

describe('first MCP requests, before FastMCP emits connect', () => {
	it.each([false, true])(
		'negotiates app-only tools (Apps = %s), denies hidden calls and filters skills',
		async (apps) => {
			const policy = parseToolPolicy(['--profiles=develop'])
			const { tools, server, names } = registry(policy)
			const resources: Parameters<FastMCP['addResource']>[0][] = []
			server.addResource = (resource) => {
				resources.push(resource)
			}
			class Session extends FastMCPSession {}
			registerSkills(server, Session, policy)
			const writable = attachBuildMapApps(Session)
			registerBuildMapApp(server, buildMapApp({ version: '0.0.0', writable }))
			const session = new Session({
				auth: { apps: false },
				name: 'profiles-test',
				version: '0.0.0',
				logger: { debug() {}, error() {}, info() {}, log() {}, warn() {} },
				ping: { enabled: false },
				roots: { enabled: false },
				transportType: 'stdio',
				prompts: [],
				resources,
				resourcesTemplates: [],
				tools,
			})
			const capabilities = apps ? { extensions: { [MCP_APPS_EXTENSION]: { mimeTypes: [MCP_APP_MIME] } } } : {}
			const client = new Client({ name: 'test', version: '0.0.0' }, { capabilities })
			const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
			const connecting = session.connect(serverSide)
			try {
				await client.connect(clientSide)
				const first = (await client.listTools()).tools
				expect(first.map((tool: Tool<FastMCPSessionAuth>) => tool.name)).toEqual(
					apps ? [...names, ...BUILD_MAP_APP_TOOLS] : names,
				)
				expect(writable()).toBe(apps)
				for (const name of ['publish_extension', 'list_pay_apps', ...(apps ? [] : BUILD_MAP_APP_TOOLS)]) {
					await expect(client.callTool({ name, arguments: {} })).rejects.toThrow('Unknown tool')
				}
				const skills = await client.request({ method: 'skills/list' }, z.any())
				const listed = await client.callTool({ name: 'get_skill', arguments: {} })
				const uris = JSON.parse(listed.content[0].text).skills.map((entry: { uri: string }) => entry.uri)
				expect(uris).toEqual(skills.skills.map((entry: { uri: string }) => entry.uri))
				expect(uris).toContain('skill://extension-build/SKILL.md')
				const uri = 'skill://extension-paywall/SKILL.md'
				expect(uris).not.toContain(uri)
				await expect(client.request({ method: 'skills/get', params: { uri } }, z.any())).rejects.toThrow()
				await expect(client.readResource({ uri })).rejects.toThrow()
			} finally {
				await connecting
				await client.close()
				await session.close()
			}
		},
	)
})
