// Test the packed entry point, including FastMCP's actual JSON Schema conversion.
// Run after the workspace build. The extracted package uses the same dependencies as CI.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(import.meta.url)
const fromFastMcp = createRequire(require.resolve('fastmcp'))
const { Client } = fromFastMcp('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = fromFastMcp('@modelcontextprotocol/sdk/client/stdio.js')

async function checkTools(dir, pkg, all) {
	// Default mirrors a keyless client. Explicit all also exposes the local
	// testing adapter, and the UI capability enables page-only tools.
	const args = all ? ['--profiles=all'] : []
	const capabilities = all
		? { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } }
		: {}
	const client = new Client({ name: 'extenshi-package-check', version: '1.0.0' }, { capabilities })
	try {
		await client.connect(
			new StdioClientTransport({
				command: process.execPath,
				args: [join(dir, 'package', pkg.bin['extenshi-mcp']), ...args],
				cwd: dir,
				env: { HOME: dir, EXTENSHI_NO_UPDATE_CHECK: '1', EXTENSHI_TELEMETRY: 'off', DO_NOT_TRACK: '1' },
			}),
		)
		assert.equal(client.getServerVersion()?.version, pkg.version)
		// The SDK sends notifications/initialized without waiting for the server.
		// A round trip lets FastMCP apply the advertised UI capability before listing.
		await client.ping()
		const missing = []
		const names = new Set()
		let fields = 0
		let cursor
		do {
			const page = await client.listTools({ cursor })
			for (const tool of page.tools) {
				names.add(tool.name)
				if (!tool.description?.trim()) missing.push(tool.name)
				for (const [name, field] of Object.entries(tool.inputSchema.properties ?? {})) {
					fields++
					if (!field.description?.trim()) missing.push(`${tool.name}.${name}`)
				}
			}
			cursor = page.nextCursor
		} while (cursor)
		assert.ok(fields > 0, 'Expected input parameters')
		assert.equal(names.has('preview_extension'), all)
		assert.equal(names.has('plan_extension_modules'), all)
		assert.equal(names.has('apply_extension_modules'), all)
		if (all) {
			const manifest = join(dir, 'manifest.json')
			const before = JSON.stringify({ manifest_version: 3, name: 'Package test', version: '1.0' })
			writeFileSync(manifest, before)
			const preview = await client.callTool({
				name: 'plan_extension_modules',
				arguments: { browser: 'chrome', modules: ['sync'] },
			})
			const plan = JSON.parse(preview.content[0].text)
			assert.equal(plan.status, 'ready')
			assert.equal(readFileSync(manifest, 'utf8'), before)
			const result = await client.callTool({
				name: 'apply_extension_modules',
				arguments: { planId: plan.planId, confirm: true },
			})
			assert.equal(JSON.parse(result.content[0].text).status, 'applied')
			assert.deepEqual(JSON.parse(readFileSync(manifest, 'utf8')).permissions, ['storage'])
			if (process.env.EXTENSHI_TEST_PREVIEW === '1') {
				const opened = await client.callTool({
					name: 'preview_extension',
					arguments: { dir: '.', surface: 'options', trusted: true, sample: 'product' },
				})
				assert.ok(!opened.isError, opened.content[0].text)
				const demo = JSON.parse(opened.content[0].text)
				assert.equal(demo.status, 'opened')
				assert.equal(demo.matrixEvidence, false)
				assert.equal(demo.surface, 'options')
				assert.equal(demo.sample, 'product')
				console.log('Interactive options preview OK')
			}
			assert.ok(
				names.has('build_map_view') && names.has('test_extension'),
				'Missing MCP Apps or developer tools',
			)
		}
		assert.deepEqual(missing, [], 'Missing MCP descriptions: ' + missing.join(', '))
		if (all || names.has('list_extension_templates')) {
			const catalog = await client.callTool({
				name: 'list_extension_templates',
				arguments: {
					browser: 'firefox',
					framework: 'vue-ts',
					task: 'ai-assistant',
					modules: ['sync', 'subscription'],
				},
			})
			assert.ok(!catalog.isError, 'Expected a keyless starter catalog')
			assert.match(catalog.content[0].text, /Vue \+ TypeScript/)
			assert.match(catalog.content[0].text, /sidebar_action/)
			assert.match(catalog.content[0].text, /Union of required permissions: storage/)
			assert.match(catalog.content[0].text, /mock mode/)
		}
		const result = await client.callTool({ name: 'get_skill', arguments: {} })
		assert.ok(
			!result.isError && JSON.parse(result.content[0].text).skills.length > 0,
			'Expected built-in skills without credentials',
		)
		console.log(
			`${pkg.name}@${pkg.version} (${all ? 'all' : 'default'}): ${names.size} tools, ${fields} parameters described, get_skill OK`,
		)
	} finally {
		await client.close()
	}
}

const dir = mkdtempSync(join(root, '.package-check-'))
try {
	const [archive] = JSON.parse(
		execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', dir], {
			cwd: root,
			encoding: 'utf8',
		}),
	)
	execFileSync('tar', ['-xzf', join(dir, archive.filename), '-C', dir])
	const pkg = JSON.parse(readFileSync(join(dir, 'package/package.json'), 'utf8'))
	for (const hook of ['preinstall', 'install', 'postinstall']) {
		assert.ok(!Object.hasOwn(pkg.scripts ?? {}, hook), `Unexpected npm install hook: ${hook}`)
	}
	assert.ok(!archive.files.some(({ path }) => path === 'binding.gyp' || path === 'scripts/postinstall.cjs'))

	await checkTools(dir, pkg, false)
	await checkTools(dir, pkg, true)
} finally {
	rmSync(dir, { recursive: true, force: true })
}
