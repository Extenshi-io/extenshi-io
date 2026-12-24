import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bff } from './bff.js'
import { parseToolPolicy } from './tool-profiles.js'
import { type Capability, registerTools } from './tools.js'

const projectId = '11111111-1111-4111-8111-111111111111'
const pageId = '22222222-2222-4222-8222-222222222222'
const hash = 'a'.repeat(64)
const NAMES = [
	'get_custom_html',
	'upload_custom_html',
	'publish_custom_homepage',
	'publish_custom_welcome_page',
	'restore_page_builder',
]

function toolsWith(
	stub: Partial<Bff>,
	{ profile, auth = 'api-key' }: { profile?: string; auth?: 'api-key' | 'oauth' } = { profile: 'growth' },
) {
	const tools: Record<string, any> = {}
	registerTools(
		{ addTool: (t: { name: string }) => (tools[t.name] = t) } as unknown as Parameters<
			typeof registerTools
		>[0],
		{
			auth,
			policy: parseToolPolicy([], profile),
			cfg: { bffUrl: '', scanUrl: '', docsUrl: '' },
			capabilities: new Set<Capability>(auth === 'oauth' ? ['read', 'docs'] : ['read', 'docs', 'scan']),
			getBff: () => stub as Bff,
			requireApiKey: () => 'ek_test',
		},
	)
	return tools
}

let root: string
let workspace: string
let cwd: string
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'mcp-html-'))
	workspace = join(root, 'workspace')
	mkdirSync(workspace)
	writeFileSync(join(workspace, 'index.html'), '<h1>Hi</h1>')
	writeFileSync(join(workspace, 'notes.txt'), 'private')
	writeFileSync(join(workspace, 'large.html'), Buffer.alloc(900_001, 32))
	writeFileSync(join(root, 'outside.html'), '<h1>Outside</h1>')
	symlinkSync(join(root, 'outside.html'), join(workspace, 'link.html'))
	symlinkSync(join(workspace, 'notes.txt'), join(workspace, 'notes.html'))
	cwd = process.cwd()
	process.chdir(workspace)
})
afterEach(() => {
	process.chdir(cwd)
	rmSync(root, { recursive: true, force: true })
})

it('lists the tools only on the local server with an opted-in profile', () => {
	expect(Object.keys(toolsWith({}))).toEqual(expect.arrayContaining(NAMES))
	expect(Object.keys(toolsWith({}, { profile: 'all' }))).toEqual(expect.arrayContaining(NAMES))
	for (const options of [{}, { profile: 'develop' }, { profile: 'all', auth: 'oauth' as const }])
		for (const name of NAMES) expect(Object.keys(toolsWith({}, options))).not.toContain(name)
})

it('uploads a workspace file after the latest homepage version, or to a welcome page', async () => {
	const uploadCustomHomepage = vi.fn(async () => ({ version: 3, hash }))
	const uploadCustomWelcome = vi.fn(async () => ({ hash }))
	const getCustomHtml = vi.fn(async () => ({ homepage: { history: [{ version: 2 }] } }))
	const { upload_custom_html: upload } = toolsWith({
		uploadCustomHomepage,
		uploadCustomWelcome,
		getCustomHtml,
	})
	const file = { filename: 'index.html', base64: Buffer.from('<h1>Hi</h1>').toString('base64') }
	await upload.execute({ projectId, filePath: 'index.html' }, {})
	expect(uploadCustomHomepage).toHaveBeenCalledWith({ projectId, expected: 2, ...file })
	await upload.execute({ projectId, filePath: 'index.html', welcomePageId: pageId }, {})
	expect(uploadCustomWelcome).toHaveBeenCalledWith({ projectId, pageId, ...file })
	expect(getCustomHtml).toHaveBeenCalledTimes(1)
})

it.each(['../outside.html', 'link.html', 'notes.txt', 'notes.html', 'large.html', 'missing.html'])(
	'refuses %s without a request',
	async (filePath) => {
		const getCustomHtml = vi.fn()
		await expect(
			toolsWith({ getCustomHtml }).upload_custom_html.execute({ projectId, filePath }, {}),
		).rejects.toThrow()
		expect(getCustomHtml).not.toHaveBeenCalled()
	},
)

it('publishes only a fully named draft', async () => {
	const publishCustomHomepage = vi.fn(async () => ({ status: 'verified' }))
	const publishCustomWelcome = vi.fn(async () => ({ active: hash }))
	const tools = toolsWith({ publishCustomHomepage, publishCustomWelcome })
	const draft = { projectId, version: 3, hash, host: 'a.example.org' }
	expect(tools.publish_custom_homepage.parameters.safeParse(draft).success).toBe(false)
	await tools.publish_custom_homepage.execute({ ...draft, expectedActiveVersion: 0 }, {})
	expect(publishCustomHomepage).toHaveBeenCalledWith({ ...draft, expected: 0 })
	const welcome = { projectId, welcomePageId: pageId, hash }
	expect(tools.publish_custom_welcome_page.parameters.safeParse(welcome).success).toBe(false)
	await tools.publish_custom_welcome_page.execute({ ...welcome, expectedActiveHash: null }, {})
	expect(publishCustomWelcome).toHaveBeenCalledWith({ projectId, pageId, hash, expected: null })
})

it('returns to the builder only against a named current version', async () => {
	const restoreHomepageBuilder = vi.fn(async () => ({ removed: true }))
	const restoreWelcomeBuilder = vi.fn(async () => ({ active: null }))
	const { restore_page_builder: restore } = toolsWith({ restoreHomepageBuilder, restoreWelcomeBuilder })
	await restore.execute({ projectId, expectedActiveVersion: 3 }, {})
	expect(restoreHomepageBuilder).toHaveBeenCalledWith({ projectId, expected: 3 })
	await restore.execute({ projectId, welcomePageId: pageId, expectedActiveHash: hash }, {})
	expect(restoreWelcomeBuilder).toHaveBeenCalledWith({ projectId, pageId, expected: hash })
	for (const args of [{}, { welcomePageId: pageId }, { expectedActiveHash: hash }])
		await expect(restore.execute({ projectId, ...args }, {})).rejects.toThrow('expectedActiveVersion')
})

it('passes the reason of a refusal through', async () => {
	const message = 'CUSTOM_HTML_SCOPE_REQUIRED: this key needs the custom_html.write permission.'
	const getCustomHtml = vi.fn(async () => {
		throw new Error(message)
	})
	await expect(toolsWith({ getCustomHtml }).get_custom_html.execute({ projectId }, {})).rejects.toThrow(
		message,
	)
})
