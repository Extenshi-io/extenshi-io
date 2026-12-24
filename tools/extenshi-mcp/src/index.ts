#!/usr/bin/env node
/**
 * @extenshi/mcp — Model Context Protocol server for extension developers.
 *
 * Runs locally over stdio inside an MCP client (Claude Code/Desktop, Cursor)
 * and exposes the Extenshi catalog as tools: market-research reads against the
 * public BFF, plus a paid `scan_extension` that reuses the CLI scan path, and a
 * local `publish_extension`.
 *
 * The TOOLS themselves live in `tools.ts` (transport-agnostic) so the sibling
 * remote OAuth server (`@extenshi/mcp-server`) reuses the exact same registry.
 * This file is just the stdio wiring: it injects deps that resolve identity
 * from the environment (one `ek_…` key) and narrows capabilities to the selected profiles.
 *
 * Auth: an `ek_…` API key is required for account-backed tools. Over stdio there are no request headers,
 * so the key comes from the environment (EXTENSHI_API_KEY) / `~/.extenshi`
 * config — see config.ts. The backend independently enforces the key, so this
 * is defense in depth, not the only gate.
 *
 * NB: stdout is the MCP protocol channel — never write to it (use stderr).
 */

import { createRequire } from 'node:module'
import path from 'node:path'
import { FastMCP, FastMCPSession, type FastMCPSessionAuth, UserError } from 'fastmcp'
import { type Bff, makeBff } from './bff.js'
import { buildMapApp, registerBuildMapApp } from './build-map-app.js'
import { mapClient } from './build-map-store.js'
import { readBuildMapSummary } from './build-map-summary.js'
import { buildMapAgent } from './build-map-tools.js'
import { attachBuildMapApps } from './build-map-ui.js'
import { loadConfig } from './config.js'
import { ExtensionPreview } from './extension-preview.js'
import { ExtensionSessions, testEndpoints } from './extension-sessions.js'
import { instrumentMcpAnalytics } from './mcp-analytics.js'
import { previewSharing } from './preview-sharing.js'
import { registerSkills } from './skills.js'
import { reportServerStarted } from './startup.js'
import { flushTelemetry, initTelemetry } from './telemetry.js'
import { localTesting } from './testing-tools.js'
import { explicitDevelop, parseToolPolicy, type ToolPolicy, toolAllowed } from './tool-profiles.js'
import {
	type Capability,
	getServerInstructions,
	MISSING_KEY_MESSAGE,
	registerTools,
	SERVER_NAME,
	type ToolDeps,
} from './tools.js'
import { checkForUpdate } from './update-check.js'

// The publisher logs progress with console.log. Reserve stdout for JSON-RPC
// in this executable only, leaving library and hosted consumers untouched.
console.log = console.error

const require = createRequire(import.meta.url)
const pkg = require('../package.json') as { version: string }

// Only the launch arguments and the client environment control tool selection.
let policy: ToolPolicy
try {
	policy = parseToolPolicy(process.argv.slice(2), process.env.EXTENSHI_MCP_PROFILES)
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error))
	process.exit(1)
}

initTelemetry({ surface: 'mcp', version: pkg.version })

const cfg = loadConfig()

/** Return the configured key or refuse with an actionable instruction. */
function requireKey(): string {
	if (!cfg.apiKey) throw new UserError(MISSING_KEY_MESSAGE)
	return cfg.apiKey
}

/** Build a BFF client bound to the developer's env key (verifies key presence). */
function bff(): Bff {
	return makeBff(cfg.bffUrl, requireKey())
}

const capabilities = new Set<Capability>(['read', 'docs', 'scan', 'publish'])

const server = new FastMCP<FastMCPSessionAuth>({
	// FastMCP applies canAccess only when a session has an auth context.
	// This flag describes the host UI. API credentials are still resolved by requireKey.
	authenticate: async () => ({ apps: false }),
	name: SERVER_NAME,
	// FastMCP types `version` as a semver template literal; package.json gives a plain string.
	version: pkg.version as `${number}.${number}.${number}`,
	instructions: getServerInstructions(capabilities, 'api-key', policy),
})

// stdio identity is fixed (env key) — the call context is ignored. ALL four
// capabilities are enabled: the local client has a filesystem and store creds.
// How this server introduces itself to the author's build map: its release and graph revision.
const mapAs = mapClient('mcp', pkg.version)

const sessions = explicitDevelop(policy)
	? new ExtensionSessions({
			overrideKeys: process.env.EXTENSHI_MCP_OVERRIDE_KEYS?.split(',')
				.map((key) => key.trim())
				.filter(Boolean),
			endpoints: testEndpoints(process.env.EXTENSHI_MCP_TEST_ENDPOINTS),
			pages: testEndpoints(process.env.EXTENSHI_MCP_TEST_PAGES),
			storageKeys: process.env.EXTENSHI_MCP_STORAGE_KEYS?.split(',').map((key) => key.trim()),
			capture: process.env.EXTENSHI_MCP_CAPTURE === '1',
			interact: process.env.EXTENSHI_MCP_INTERACT === '1',
		})
	: undefined
const preview = sessions
	? new ExtensionPreview(undefined, cfg.apiKey ? previewSharing(cfg.bffUrl, cfg.apiKey) : undefined)
	: undefined
const stdioDeps: ToolDeps = {
	policy,
	testing: sessions
		? { ...localTesting(process.cwd()), sessions, preview, toolVersion: pkg.version }
		: undefined,
	cfg: { bffUrl: cfg.bffUrl, scanUrl: cfg.scanUrl, docsUrl: cfg.docsUrl },
	capabilities,
	getBff: () => bff(),
	requireApiKey: () => requireKey(),
	getApiKey: () => cfg.apiKey ?? undefined,
	// The client starts this server in the project it works on; the map of that project is the author's.
	readBuildMap: (projectDir) => readBuildMapSummary(path.resolve(process.cwd(), projectDir ?? '.'), mapAs),
	// Reports, variants for the author and the map itself, written to the same state file the CLI writes.
	buildMap: buildMapAgent(process.cwd(), mapAs),
}

registerTools(server, stdioDeps)
// The agent skills as skill:// resources and the Skills extension (skills/list, skills/get); get_skill is the tool.
registerSkills(server, FastMCPSession, policy)

if (toolAllowed('show_build_map', policy)) {
	const writable = attachBuildMapApps(FastMCPSession)
	registerBuildMapApp(server, buildMapApp({ version: pkg.version, writable }))
}
instrumentMcpAnalytics({ surface: 'mcp' })

// A persistent browser keeps the event loop alive after the client disconnects.
let closing: Promise<unknown> | undefined
function shutdown() {
	closing ??= Promise.allSettled([sessions?.shutdown(), preview?.shutdown(), flushTelemetry()])
	return closing
}
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
	process.once(signal, () => {
		void shutdown().then(() => process.exit(0))
	})
}
process.stdin.once('end', shutdown)
process.stdin.once('close', shutdown)
process.once('beforeExit', shutdown)

// Awaited, unlike the fire-and-forget calls around it. FastMCP's stdio `start()`
// is genuinely async — it awaits `session.connect(transport)` and only then
// registers the close handlers — so calling it and reporting on the next line
// would time the event to "we called start", not "the session connected". It
// resolves once connected rather than on shutdown, so awaiting it does not
// strand the lines below. A rejection stays as loud as it was before: nothing
// catches it, the process dies, and no event is emitted for a server that never
// served. Top-level await is available here (ESM, target ES2022).
await server.start({ transportType: 'stdio' })

// Reaching this line means a client actually EXECUTED the server and the stdio
// session connected. No code runs at npm install time.
reportServerStarted(cfg.apiKey)

// Fire-and-forget: nudge to stderr if a newer version is on npm. Never blocks
// startup, never touches stdout (the MCP channel), fully fail-soft.
void checkForUpdate(pkg.version)
