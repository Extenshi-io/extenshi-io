/**
 * publish_extension → publishArtifact → @extenshi/publisher: what the tool's
 * notes and Firefox source parameters become in the publish options. The store calls themselves
 * are the publisher's to test; here publishToStores is a spy.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { publishToStores } from '@extenshi/publisher'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bff } from './bff.js'
import {
	loadFirefoxListing,
	requireReviewerNotesSupport,
	requireSourceWithoutListingSupport,
} from './publish.js'
import type { TestingApi } from './testing-tools.js'
import { type Capability, registerTools } from './tools.js'

vi.mock('@extenshi/publisher', async (importOriginal) => ({
	...(await importOriginal<typeof import('@extenshi/publisher')>()),
	publishToStores: vi.fn(async () => ({
		success: true,
		results: {},
		summary: { total: 1, successful: 1, failed: 0, errors: [] },
	})),
}))
vi.mock('./publish-access.js', () => ({
	checkPublishAccess: vi.fn(async () => ({ allowed: true, confirmed: true })),
}))
vi.mock('./publish.js', async (original) => {
	const real = await original<typeof import('./publish.js')>()
	return {
		...real,
		validateStoreCredentials: vi.fn(async (stores, selected) =>
			selected ? [{ valid: true }] : real.validateStoreCredentials(stores),
		),
	}
})
vi.mock('./validate-artifact.js', () => ({ assertValidArtifact: vi.fn() }))
vi.mock('./telemetry.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('./telemetry.js')>()),
	captureEvent: vi.fn(),
	captureError: vi.fn(),
}))

type PublishTool = { execute: (args: Record<string, unknown>, context: unknown) => Promise<unknown> }

const projectId = '11111111-1111-4111-8111-111111111111'
const productId = '22222222-2222-4222-8222-222222222222'
const edge = '33333333-3333-4333-8333-333333333333'
const firefox = '44444444-4444-4444-8444-444444444444'
const getApproval = vi.fn()
const submit = vi.fn()
const report = vi.fn()
const inspectSubmissionFiles = vi.fn(async ({ artifactPath }) => ({
	artifactDigest: createHash('sha256').update(readFileSync(artifactPath)).digest('hex'),
	manifestDigest: 'a'.repeat(64),
	version: '1.0',
	geckoId: 'reader@reader.dev',
	blockers: [],
	warnings: [],
}))
function publishTool(): PublishTool {
	const tools: Record<string, PublishTool> = {}
	const server = {
		addTool: (t: { name: string } & PublishTool) => {
			tools[t.name] = t
		},
	}
	registerTools(server as unknown as Parameters<typeof registerTools>[0], {
		cfg: { bffUrl: 'https://bff.test', scanUrl: 'https://scan.test', docsUrl: 'https://docs.test' },
		capabilities: new Set<Capability>(['publish']),
		testing: {
			cwd: dir,
			allowedHosts: [],
			load: async () => ({ inspectSubmissionFiles }) as unknown as TestingApi,
		},
		getBff: () =>
			({
				getStoreReleaseStatus: async () => ({
					projectId,
					revision: 7,
					stores: [
						{ store: 'edge', authorListing: { productId, itemIds: [] } },
						{ store: 'firefox', authorListing: { itemIds: ['reader@reader.dev'] } },
					],
				}),
				getReleaseReadiness: async () => {
					throw new Error('PROJECT_PREMIUM_REQUIRED')
				},
				storeSubmission: submit,
				getApproval,
				reportSubmission: report,
			}) as unknown as Bff,
		getApiKey: () => 'ek_test',
	})
	return tools.publish_extension
}

const context = { reportProgress: vi.fn() }
let dir: string
let artifact: string

const ORIGINAL_CWD = process.cwd()

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'mcp-publish-'))
	// publishArtifact confines artifacts to the workspace (cwd); run the
	// tool the way a real session in the project directory would.
	process.chdir(dir)
	artifact = join(dir, 'ext.zip')
	writeFileSync(artifact, 'zip')
	vi.stubEnv('EDGE_PRODUCT_ID', productId)
	submit
		.mockReset()
		.mockImplementation(async ({ approvalId }) =>
			approvalId
				? { approvalId, status: 'dispatching', claimed: true }
				: { approvalId: edge, status: 'pending', claimed: false },
		)
	report.mockReset().mockResolvedValue({ recorded: true })
	vi.stubEnv('EDGE_CLIENT_ID', 'cid')
	vi.stubEnv('EDGE_API_KEY', 'key')
	vi.mocked(publishToStores).mockClear()
})
afterEach(() => {
	process.chdir(ORIGINAL_CWD)
	vi.unstubAllEnvs()
	rmSync(dir, { recursive: true, force: true })
})

it('keeps validate_only independent of project preflight and never uploads', async () => {
	vi.stubEnv('EDGE_API_KEY', undefined)
	const result = await publishTool().execute(
		{ artifact_path: 'not-opened.zip', stores: ['edge'], validate_only: true },
		context,
	)
	expect(JSON.parse(String(result))).toEqual({ checks: [{ store: 'edge', configured: false, valid: false }] })
	expect(publishToStores).not.toHaveBeenCalled()
})

function dispatch() {
	const tool = publishTool()
	return {
		execute: (args: Record<string, unknown>, ctx: unknown) =>
			tool.execute(
				{
					project_id: projectId,
					approval_ids: args.stores?.toString() === 'firefox' ? { firefox } : { edge },
					...args,
				},
				ctx,
			),
	}
}

describe('publish_extension notes', () => {
	it('passes release_notes and reviewer_notes to the publisher as separate fields', async () => {
		await dispatch().execute(
			{
				artifact_path: artifact,
				stores: ['edge'],
				release_notes: 'Fixes',
				reviewer_notes: ' Test account in the listing notes ',
			},
			context,
		)
		expect(vi.mocked(publishToStores).mock.calls[0][0]).toMatchObject({
			stores: ['edge'],
			releaseNotes: 'Fixes',
			reviewerNotes: 'Test account in the listing notes',
		})
	})

	it('leaves reviewer notes unset when blank', async () => {
		await dispatch().execute({ artifact_path: artifact, stores: ['edge'], reviewer_notes: '  ' }, context)
		expect(vi.mocked(publishToStores).mock.calls[0][0].reviewerNotes).toBeUndefined()
	})

	it('refuses reviewer notes with a publisher too old to send them', () => {
		expect(() => requireReviewerNotesSupport({})).toThrow(/predates reviewer_notes/)
		expect(() => requireReviewerNotesSupport({ AMO_APPROVAL_NOTES_MAX: 3000 })).not.toThrow()
	})
})

describe('publish_extension source_path without listing_path', () => {
	const firefox = { artifact_path: '', stores: ['firefox'] }
	beforeEach(() => {
		firefox.artifact_path = artifact
		vi.stubEnv('FIREFOX_ADDON_GUID', 'reader@reader.dev')
		vi.stubEnv('FIREFOX_JWT_ISSUER', 'user:1:2')
		vi.stubEnv('FIREFOX_JWT_SECRET', 'secret')
	})

	it('sends only the source archive to the publisher, with the notes and no listing', async () => {
		const source = join(dir, 'amo-source.zip')
		writeFileSync(source, 'zip')
		await dispatch().execute(
			{ ...firefox, source_path: source, release_notes: 'Fixes', reviewer_notes: 'npm ci && npm run build' },
			context,
		)
		const options = vi.mocked(publishToStores).mock.calls[0][0]
		expect(options).toMatchObject({
			stores: ['firefox'],
			releaseNotes: 'Fixes',
			reviewerNotes: 'npm ci && npm run build',
		})
		expect(options.storeConfigs.firefox).toEqual({
			addonGuid: 'reader@reader.dev',
			jwtIssuer: 'user:1:2',
			jwtSecret: 'secret',
			sourceFilePath: expect.stringMatching(/source\.zip$/),
		})
		expect(existsSync(options.storeConfigs.firefox?.sourceFilePath ?? '')).toBe(false)
		expect(options.storeConfigs.firefox).not.toHaveProperty('listing')
	})

	it('refuses a missing source archive before any upload', async () => {
		await expect(
			dispatch().execute({ ...firefox, source_path: join(dir, 'missing.zip') }, context),
		).rejects.toThrow(/File not found/)
		expect(publishToStores).not.toHaveBeenCalled()
	})

	it('refuses a source file that is not an archive AMO accepts', async () => {
		const source = join(dir, 'source.rar')
		writeFileSync(source, 'rar')
		await expect(dispatch().execute({ ...firefox, source_path: source }, context)).rejects.toThrow(
			/AMO accepts source archives as/,
		)
		expect(publishToStores).not.toHaveBeenCalled()
	})

	it('refuses source_path when firefox is not among the stores', async () => {
		const source = join(dir, 'amo-source.zip')
		writeFileSync(source, 'zip')
		await expect(
			dispatch().execute({ artifact_path: artifact, stores: ['edge'], source_path: source }, context),
		).rejects.toThrow(/include firefox in stores/)
		expect(publishToStores).not.toHaveBeenCalled()
	})

	it('still needs listing_path for screenshots_dir', async () => {
		await expect(dispatch().execute({ ...firefox, screenshots_dir: dir }, context)).rejects.toThrow(
			/screenshots_dir needs listing_path/,
		)
		const source = join(dir, 'amo-source.zip')
		writeFileSync(source, 'zip')
		await expect(
			dispatch().execute({ ...firefox, source_path: source, screenshots_dir: dir }, context),
		).rejects.toThrow(/screenshots_dir needs listing_path/)
		expect(() => loadFirefoxListing({ screenshotsDir: dir })).toThrow(/screenshots_dir needs listing_path/)
		expect(publishToStores).not.toHaveBeenCalled()
	})

	it('refuses with a publisher too old to upload source without a listing', () => {
		expect(() => requireSourceWithoutListingSupport({})).toThrow(/predates source_path without listing_path/)
		expect(() => requireSourceWithoutListingSupport({ AMO_SOURCE_WITHOUT_LISTING: true })).not.toThrow()
	})
})

describe('owner grants on the existing publish tool', () => {
	const args = () => ({ project_id: projectId, stores: ['edge'], artifact_path: artifact })
	it('refuses implicit targets and never submits a proposal, even on a repeated call', async () => {
		await expect(publishTool().execute({ artifact_path: artifact }, context)).rejects.toThrow(/project_id/)
		await expect(publishTool().execute({ ...args(), approval_ids: { firefox } }, context)).rejects.toThrow(
			/one approval ID/,
		)
		const out = JSON.parse(
			String(await publishTool().execute({ ...args(), reviewer_notes: 'private' }, context)),
		)
		expect(out.stores[0]).toMatchObject({ status: 'pending', approvalId: edge, submitted: false })
		expect(JSON.stringify(submit.mock.calls)).not.toContain('private')
		expect(JSON.stringify(submit.mock.calls)).not.toContain(artifact)
		submit.mockResolvedValueOnce({ approvalId: edge, status: 'approved', claimed: false })
		await publishTool().execute(args(), context)
		expect(publishToStores).not.toHaveBeenCalled()
	})
	it('binds account, bytes and notes, omits secrets and never infers permission from approved status', async () => {
		await publishTool().execute(args(), context)
		const first = submit.mock.calls[0][0].submission
		vi.stubEnv('EDGE_CLIENT_ID', 'second-private-client')
		writeFileSync(artifact, 'other')
		submit.mockResolvedValueOnce({ approvalId: edge, status: 'approved', claimed: false })
		await dispatch().execute({ ...args(), release_notes: 'private release' }, context)
		const next = submit.mock.calls[1][0].submission
		for (const key of ['artifactDigest', 'accountDigest', 'releaseNotesDigest'])
			expect(next[key]).not.toEqual(first[key])
		expect(JSON.stringify(next)).not.toMatch(/private|second-private-client/)
		expect(publishToStores).not.toHaveBeenCalled()
	})
	it('publishes the inspected copy even when the workspace changes during the claim', async () => {
		submit.mockImplementationOnce(async () => {
			writeFileSync(artifact, 'replaced')
			return { approvalId: edge, status: 'dispatching', claimed: true }
		})
		let observed = ''
		vi.mocked(publishToStores).mockImplementationOnce(async (options) => {
			observed = readFileSync(options.packagePaths.edge as string, 'utf8')
			return {
				success: true,
				results: { edge: { store: 'edge', success: true } },
				summary: { total: 1, successful: 1, failed: 0, errors: [] },
			}
		})
		await dispatch().execute(args(), context)
		expect(observed).toBe('zip')
		expect(report).toHaveBeenCalledWith({ id: edge, outcome: 'submitted' })
	})
	it.each([undefined, 'op1'])(
		'records the last accepted Edge operation after a timeout (%s)',
		async (operationId) => {
			vi.mocked(publishToStores).mockResolvedValueOnce({
				success: false,
				results: {
					edge: {
						store: 'edge',
						success: false,
						operationId,
						uploadOperationId: 'up1',
						errorMessage: 'timeout with secret',
					},
				},
				summary: { total: 1, successful: 0, failed: 1, errors: [] },
			})
			const out = String(await dispatch().execute(args(), context))
			expect(out).not.toContain('secret')
			expect(JSON.parse(out).stores[0].status).toBe('uncertain')
			expect(report).toHaveBeenCalledWith({
				id: edge,
				outcome: 'uncertain',
				operation: operationId ? { kind: 'publish', id: operationId } : { kind: 'upload', id: 'up1' },
			})
		},
	)
	it('does not retry the successful store and stops after an ambiguous result in the other store', async () => {
		vi.stubEnv('FIREFOX_ADDON_GUID', 'reader@reader.dev')
		vi.stubEnv('FIREFOX_JWT_ISSUER', 'user:1:2')
		vi.stubEnv('FIREFOX_JWT_SECRET', 'secret')
		submit.mockResolvedValueOnce({ approvalId: edge, status: 'submitted', claimed: false })
		vi.mocked(publishToStores).mockRejectedValueOnce(new Error('timeout with secret'))
		const out = String(
			await publishTool().execute(
				{ ...args(), stores: ['edge', 'firefox'], approval_ids: { edge, firefox } },
				context,
			),
		)
		expect(out).not.toContain('secret')
		expect(JSON.parse(out).stores).toMatchObject([
			{ status: 'submitted', submitted: false },
			{ status: 'uncertain', submitted: null },
		])
		expect(publishToStores).toHaveBeenCalledTimes(1)
		expect(vi.mocked(publishToStores).mock.calls[0][0].stores).toEqual(['firefox'])
		expect(report).toHaveBeenCalledWith({ id: firefox, outcome: 'uncertain' })
	})
	it('reconciles a lost claim response without dispatching from a status read', async () => {
		submit.mockRejectedValueOnce(new Error('timeout'))
		getApproval.mockResolvedValueOnce({ approvalId: edge, kind: 'store.submit', status: 'dispatching' })
		const out = JSON.parse(String(await dispatch().execute(args(), context)))
		expect(getApproval).toHaveBeenCalledWith({ approvalId: edge })
		expect(out.stores[0]).toMatchObject({ status: 'unconfirmed', lastStatus: 'dispatching' })
		expect(publishToStores).not.toHaveBeenCalled()
	})
	it.each(['expired', 'revoked', 'superseded', 'dispatching', 'uncertain'])(
		'blocks %s even with an approval id',
		async (status) => {
			submit.mockResolvedValueOnce({ approvalId: edge, claimed: false, status })
			await dispatch().execute(args(), context)
			expect(publishToStores).not.toHaveBeenCalled()
		},
	)
})
