import { publishToStores } from '@extenshi/publisher'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prepareInput, prepareStoreSubmission } from './prepare-submission.js'
import { validateStoreCredentials } from './publish.js'
import { checkPublishAccess } from './publish-access.js'
import type { TestingApi } from './testing-tools.js'

vi.mock('@extenshi/publisher', async (original) => ({
	...(await original<typeof import('@extenshi/publisher')>()),
	publishToStores: vi.fn(),
}))
vi.mock('./publish.js', async (original) => ({
	...(await original<typeof import('./publish.js')>()),
	validateStoreCredentials: vi.fn(),
}))
const projectId = '11111111-1111-4111-8111-111111111111'
const productId = '22222222-2222-4222-8222-222222222222'
const item = 'a'.repeat(32)
const artifactDigest = 'a'.repeat(64)
const manifestDigest = 'b'.repeat(64)
const listingDigest = 'c'.repeat(64)
const guid = 'reader@dev.io'
const chrome = { store: 'chrome' as const, artifactPath: 'extension.zip' }
const input = prepareInput.parse({ projectId, targets: [chrome] })
const request = vi.fn()
const release = {
	version: '1',
	browser: 'chrome',
	locales: ['en'],
	artifactDigest,
	manifestDigest,
	listingDigest,
}
const readiness = {
	projectId,
	revision: 7,
	ready: true,
	ciVerified: false,
	release,
	blockers: [],
	checks: ['listing', 'screenshots'].map((kind) => ({ kind, verification: 'passed', locale: 'en' })),
}
function fixture() {
	const inspect = vi.fn().mockResolvedValue({
		version: '1',
		artifactDigest,
		manifestDigest,
		listingDigest,
		blockers: [],
		warnings: [],
	})
	const client = {
		getStoreReleaseStatus: vi.fn().mockResolvedValue({
			projectId,
			revision: 7,
			stores: [
				{ store: 'chrome', authorListing: { itemIds: [item] } },
				{ store: 'edge', authorListing: { itemIds: [], productId } },
				{ store: 'firefox', authorListing: { itemIds: [guid] } },
			],
		}),
		getReleaseReadiness: vi.fn().mockResolvedValue(readiness),
	}
	const deps = {
		client,
		testing: {
			cwd: '/workspace',
			allowedHosts: [],
			load: async () => ({ inspectSubmissionFiles: inspect }) as unknown as TestingApi,
		},
		bffUrl: 'https://test.invalid',
		apiKey: 'ek_secret',
	}
	return { client, inspect, deps }
}
beforeEach(() => {
	vi.resetAllMocks()
	vi.stubGlobal(
		'fetch',
		request.mockImplementation(async () => Response.json({ allowed: true, reason: 'flag-on' })),
	)
	for (const [k, v] of Object.entries({
		CHROME_APP_ID: item,
		CHROME_PUBLISHER_ID: projectId,
		CHROME_SERVICE_ACCOUNT_KEY: '{"secret":true}',
		FIREFOX_ADDON_GUID: guid,
		FIREFOX_JWT_ISSUER: 'secret',
		FIREFOX_JWT_SECRET: 'secret',
		EDGE_PRODUCT_ID: productId,
		EDGE_CLIENT_ID: 'secret',
		EDGE_API_KEY: 'secret',
	}))
		vi.stubEnv(k, v)
	vi.mocked(validateStoreCredentials).mockImplementation(async (stores) => [
		{ store: stores?.[0] ?? 'chrome', configured: true, valid: true },
	])
})
afterEach(() => {
	expect(publishToStores).not.toHaveBeenCalled()
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
})

describe('prepare_store_submission', () => {
	it('only queries the latest browser release and access for the matching target, never sends package data', async () => {
		const { client, deps } = fixture()
		const result = await prepareStoreSubmission(input, deps)
		expect(client.getReleaseReadiness).toHaveBeenCalledWith({ projectId, browser: 'chrome' })
		expect(request).toHaveBeenCalledTimes(1)
		expect(request).toHaveBeenCalledWith(
			'https://test.invalid/cli/publish/access',
			expect.objectContaining({ body: JSON.stringify({ storeIds: { chrome: item } }) }),
		)
		expect(validateStoreCredentials).toHaveBeenCalledWith(
			['chrome'],
			expect.objectContaining({ chrome: expect.objectContaining({ appId: item }) }),
		)
		expect(result).toMatchObject({
			readyForReview: true,
			submitted: false,
			stores: [{ ciVerified: false, manualSteps: [expect.any(String)], credentials: 'valid' }],
		})
		expect(JSON.stringify(result)).not.toContain('secret')
	})
	it('keeps store failures separate, detects replaced packages and missing local or recorded locales', async () => {
		const { client, inspect, deps } = fixture()
		inspect.mockResolvedValueOnce({
			version: '2',
			artifactDigest: 'd'.repeat(64),
			manifestDigest,
			listingDigest: 'e'.repeat(64),
			previews: { locales: ['fr'] },
			blockers: [],
			warnings: [],
		})
		client.getReleaseReadiness
			.mockResolvedValueOnce({ ...readiness, checks: [] })
			.mockResolvedValueOnce({ ...readiness, release: { ...release, browser: 'edge' } })
		const result = await prepareStoreSubmission(
			{
				...input,
				targets: [
					{ ...chrome, listingPath: 'new.json', screenshotsDir: 'shots' },
					{ ...chrome, store: 'edge' },
				],
			},
			deps,
		)
		expect(result.readyForReview).toBe(false)
		expect(result.stores[0].blockers).toEqual(
			expect.arrayContaining([
				'PACKAGE_MISMATCH',
				'MANIFEST_MISMATCH',
				'LISTING_MISMATCH',
				'SCREENSHOTS_MISSING:en',
				'EVIDENCE_REQUIRED:listing:en',
				'EVIDENCE_REQUIRED:screenshots:en',
			]),
		)
		expect(result.stores[1].readyForReview).toBe(true)
	})
	it('refuses mismatched credentials or add-on ID before store requests', async () => {
		const { inspect, deps } = fixture()
		vi.stubEnv('CHROME_APP_ID', 'b'.repeat(32))
		vi.stubEnv('EDGE_PRODUCT_ID', projectId)
		inspect.mockResolvedValue({
			version: '1',
			artifactDigest,
			manifestDigest,
			geckoId: 'other@dev.io',
			blockers: [],
			warnings: [],
		})
		const result = await prepareStoreSubmission(
			{ ...input, targets: [chrome, { ...chrome, store: 'firefox' }, { ...chrome, store: 'edge' }] },
			deps,
		)
		for (const row of result.stores) expect(row.blockers).toContain('TARGET_MISMATCH')
		expect(request).not.toHaveBeenCalled()
		expect(validateStoreCredentials).not.toHaveBeenCalled()
	})
	it('preserves legacy access fallback but does not confirm access after network failure or fail-open', async () => {
		const { deps } = fixture()
		request.mockRejectedValue(new Error('secret'))
		expect((await checkPublishAccess({ ...deps, storeIds: {} })).allowed).toBe(true)
		expect((await prepareStoreSubmission(input, deps)).stores[0].blockers).toContain('ACCESS_UNCONFIRMED')
		request.mockResolvedValueOnce(Response.json({ allowed: true, reason: 'fail-open-error' }))
		expect((await prepareStoreSubmission(input, deps)).readyForReview).toBe(false)
	})
	it('does not contact stores on denial or when explicitly skipped', async () => {
		const { deps } = fixture()
		request.mockResolvedValueOnce(Response.json({ allowed: false, message: 'secret' }))
		expect((await prepareStoreSubmission(input, deps)).stores[0].blockers).toContain('ACCESS_DENIED')
		expect(
			(await prepareStoreSubmission({ ...input, checkCredentials: false }, deps)).stores[0].blockers,
		).toContain('CREDENTIALS_UNCONFIRMED')
		expect(validateStoreCredentials).not.toHaveBeenCalled()
	})
	it('keeps unavailable Pro checks and malformed packages inconclusive without returning error text', async () => {
		const { client, inspect, deps } = fixture()
		inspect.mockRejectedValue(new Error('secret'))
		client.getReleaseReadiness.mockRejectedValue(new Error('PROJECT_PREMIUM_REQUIRED secret'))
		const result = await prepareStoreSubmission(input, deps)
		expect(result.stores[0].blockers).toEqual(['INVALID_PACKAGE', 'PROJECT_PREMIUM_REQUIRED'])
		expect(JSON.stringify(result)).not.toContain('secret')
		expect(validateStoreCredentials).not.toHaveBeenCalled()
	})
	it('does not infer an add-on ID mismatch from an unreadable Firefox archive', async () => {
		const { inspect, deps } = fixture()
		inspect.mockRejectedValue(new Error('Invalid ZIP'))
		const result = await prepareStoreSubmission(
			{ ...input, targets: [{ ...chrome, store: 'firefox' }] },
			deps,
		)
		expect(result.stores[0]).toMatchObject({
			blockers: ['INVALID_PACKAGE'],
			targetId: null,
			credentials: 'not_checked',
		})
		expect(request).not.toHaveBeenCalled()
		expect(validateStoreCredentials).not.toHaveBeenCalled()
	})
	it('requires a new check if the workspace changed while checking the release', async () => {
		const { client, deps } = fixture()
		client.getReleaseReadiness.mockResolvedValue({ ...readiness, revision: 8 })
		expect((await prepareStoreSubmission(input, deps)).stores[0].blockers).toContain('WORKSPACE_CHANGED')
		expect(request).not.toHaveBeenCalled()
		expect(validateStoreCredentials).not.toHaveBeenCalled()
	})
	it('preserves readiness blockers and warnings and strips unneeded project details', async () => {
		const { client, deps } = fixture()
		client.getReleaseReadiness.mockResolvedValue({
			...readiness,
			ready: false,
			blockers: ['privacy:stale'],
			warnings: [{ code: 'TRANSLATIONS_INCOMPLETE', message: 'secret' }],
			checks: [
				...readiness.checks,
				{ kind: 'privacy', verification: 'stale', locale: null, summary: 'secret' },
			],
			document: { private: 'secret' },
		})
		const result = await prepareStoreSubmission(input, deps)
		expect(result.stores[0]).toMatchObject({
			readyForReview: false,
			blockers: ['privacy:stale'],
			warnings: ['TRANSLATIONS_INCOMPLETE'],
		})
		expect(result.stores[0].releaseChecks?.at(-1)).toEqual({
			kind: 'privacy',
			verification: 'stale',
			locale: null,
		})
		expect(JSON.stringify(result)).not.toContain('secret')
	})
	it('refuses duplicate stores and submission controls', () => {
		expect(prepareInput.safeParse({ ...input, targets: [chrome, chrome] }).success).toBe(false)
		expect(prepareInput.safeParse({ ...input, submit: true }).success).toBe(false)
		expect(prepareInput.safeParse({ ...input, targets: [{ ...chrome, allowCreate: true }] }).success).toBe(
			false,
		)
	})
})
