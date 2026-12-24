import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reconcileInput, reconcileStoreSubmission } from './reconcile-submission.js'
import { type StoreReleaseReport, storeReleaseInput, storeReleaseStatus } from './store-release-status.js'

const { chrome, firefox, edge } = vi.hoisted(() => ({ chrome: vi.fn(), firefox: vi.fn(), edge: vi.fn() }))
vi.mock('@extenshi/publisher', async (original) => ({
	...(await original<typeof import('@extenshi/publisher')>()),
	ChromeAPI: { getExtensionInfo: chrome, parseServiceAccountKey: () => ({ clientEmail: 'secret' }) },
	FirefoxAPI: { getAddonInfo: firefox },
	EdgeAPI: {
		EdgeAddonsAPI: class {
			getOperationStatus = edge
		},
	},
}))

const projectId = '11111111-1111-4111-8111-111111111111'
const productId = '22222222-2222-4222-8222-222222222222'
const itemId = 'a'.repeat(32)
const guid = 'reader@dev.io'
const report: StoreReleaseReport = {
	projectId,
	revision: 1,
	stores: [
		{ store: 'chrome', authorListing: { itemIds: [itemId] } },
		{ store: 'firefox', authorListing: { itemIds: [guid, 'reader'] } },
		{ store: 'edge', authorListing: { itemIds: [], productId } },
	],
}
const input = storeReleaseInput.parse({
	projectId,
	localStores: ['chrome', 'firefox', 'edge'],
	edgeOperation: { kind: 'publish', id: 'op-1' },
})

beforeEach(() => {
	vi.resetAllMocks()
	for (const [key, value] of Object.entries({
		CHROME_APP_ID: itemId,
		CHROME_PUBLISHER_ID: projectId,
		CHROME_SERVICE_ACCOUNT_KEY: '{"secret":true}',
		FIREFOX_ADDON_GUID: guid,
		FIREFOX_JWT_ISSUER: 'secret',
		FIREFOX_JWT_SECRET: 'secret',
		EDGE_PRODUCT_ID: productId,
		EDGE_CLIENT_ID: 'secret',
		EDGE_API_KEY: 'secret',
	}))
		vi.stubEnv(key, value)
	chrome.mockResolvedValue({
		itemId,
		submittedState: 'STAGED',
		submittedVersion: '2',
		publishedVersion: '1',
		raw: 'secret',
	})
	firefox.mockResolvedValue({ guid, status: 'pending', version: '1', reviewUrl: 'secret' })
	edge.mockResolvedValue({ id: 'op-1', status: 'Succeeded', message: 'secret' })
})
afterEach(() => vi.unstubAllEnvs())

describe('store release observations', () => {
	it('does no store reads by default and rejects a different project', async () => {
		const result = await storeReleaseStatus(report, { projectId })
		expect(result.stores.every((r) => r.local === null)).toBe(true)
		await expect(storeReleaseStatus(report, { ...input, projectId: productId })).rejects.toThrow('project')
		for (const read of [chrome, firefox, edge]) expect(read).not.toHaveBeenCalled()
	})
	it('reads only the selected store targets, projecting approved fields per provider', async () => {
		const result = await storeReleaseStatus(report, input)
		expect(edge).toHaveBeenCalledWith(productId, 'publish', 'op-1')
		expect(result.stores).toMatchObject([
			{
				local: {
					source: 'local.chrome',
					observedAt: expect.any(String),
					submitted: { state: 'STAGED', version: '2' },
					published: { version: '1' },
				},
			},
			{ local: { source: 'local.firefox', addonState: 'pending', currentVersion: '1' } },
			{ local: { source: 'local.edge', operation: { kind: 'publish', state: 'Succeeded' } } },
		])
		expect(JSON.stringify(result)).not.toContain('secret')
	})
	it('keeps provider errors private and isolates failed, unrequested and mismatched observations', async () => {
		chrome.mockRejectedValue(new Error('secret'))
		firefox.mockResolvedValue({ guid: 'other@dev.io' })
		const result = await storeReleaseStatus(report, { ...input, edgeOperation: undefined })
		expect(result.stores.map((r) => r.local)).toEqual(
			['store_unavailable', 'target_mismatch', 'operation_required'].map((reason) => ({
				state: 'unknown',
				reason,
			})),
		)
		expect(edge).not.toHaveBeenCalled()
		vi.stubEnv('CHROME_SERVICE_ACCOUNT_KEY', '/does-not-exist')
		expect(
			(
				await storeReleaseStatus(report, {
					...input,
					localStores: ['edge'],
					edgeOperation: { kind: 'upload', id: 'op-1' },
				})
			).stores[2].local,
		).toMatchObject({ operation: { kind: 'upload' } })
		expect(chrome).toHaveBeenCalledTimes(1)
	})
	it('refuses other targets, malformed operation paths and credential overrides', async () => {
		vi.stubEnv('CHROME_APP_ID', 'b'.repeat(32))
		vi.stubEnv('FIREFOX_ADDON_GUID', 'other@dev.io')
		vi.stubEnv('EDGE_PRODUCT_ID', projectId)
		const result = await storeReleaseStatus(report, input)
		expect(result.stores.map((r) => r.local)).toEqual(
			Array(3).fill({ state: 'unknown', reason: 'target_mismatch' }),
		)
		for (const read of [chrome, firefox, edge]) expect(read).not.toHaveBeenCalled()
		expect(
			storeReleaseInput.safeParse({ ...input, edgeOperation: { kind: 'publish', id: '../secret' } }).success,
		).toBe(false)
		expect(storeReleaseInput.safeParse({ ...input, apiKey: 'secret' }).success).toBe(false)
	})
})

describe('reconcile_store_submission', () => {
	const approvalId = '33333333-3333-4333-8333-333333333333'
	const client = {
		submissionAttempt: vi.fn(),
		getStoreReleaseStatus: vi.fn(),
		reconcileSubmission: vi.fn(),
	}
	const run = () => reconcileStoreSubmission({ approvalId }, client)
	const edgeAttempt = {
		id: approvalId,
		status: 'uncertain',
		projectId,
		store: 'edge',
		targetId: productId,
		version: '2',
		accountDigest: createHash('sha256').update('secret').digest('hex'),
		publisherId: null,
		operation: input.edgeOperation,
	}
	const chromeAttempt = {
		...edgeAttempt,
		store: 'chrome',
		targetId: itemId,
		publisherId: projectId,
		operation: undefined,
	}
	const firefoxAttempt = { ...edgeAttempt, store: 'firefox', targetId: guid, operation: undefined }
	beforeEach(() => {
		client.getStoreReleaseStatus.mockResolvedValue(report)
		client.submissionAttempt.mockResolvedValue(edgeAttempt)
		client.reconcileSubmission.mockResolvedValue({ recorded: true })
	})
	it('does not accept an operation chosen by the caller', () => {
		expect(reconcileInput.safeParse({ approvalId, operation: { kind: 'publish', id: 'x' } }).success).toBe(
			false,
		)
	})
	it.each(['Failed', 'Succeeded'])(
		'records only the original Edge publish operation on %s',
		async (state) => {
			edge.mockResolvedValue({ id: 'op-1', status: state, message: 'secret' })
			const out = await run()
			expect(edge).toHaveBeenCalledWith(productId, 'publish', 'op-1')
			expect(client.reconcileSubmission).toHaveBeenCalledWith({
				id: approvalId,
				evidence: { store: 'edge', operation: input.edgeOperation, state },
			})
			expect(out.status).toBe(state === 'Failed' ? 'failed' : 'submitted')
			expect(JSON.stringify(out)).not.toMatch(/secret|op-1|accountDigest/)
		},
	)
	it('keeps an upload success, unknown, mismatched and unavailable operation blocked', async () => {
		client.submissionAttempt.mockResolvedValueOnce({
			...edgeAttempt,
			operation: { kind: 'upload', id: 'op-1' },
		})
		expect((await run()).status).toBe('uncertain')
		for (const value of [
			{ id: 'op-1', status: 'InProgress' },
			{ id: 'different', status: 'Failed' },
			{ id: 'op-1', status: 'other' },
		]) {
			edge.mockResolvedValueOnce(value)
			expect((await run()).status).toBe('uncertain')
		}
		edge.mockRejectedValueOnce(new Error('secret'))
		expect(JSON.stringify(await run())).not.toContain('secret')
		expect(client.reconcileSubmission).not.toHaveBeenCalled()
	})
	it('never probes a different account, changed target, missing operation or completed request', async () => {
		for (const change of [
			{ accountDigest: 'a'.repeat(64) },
			{ targetId: projectId },
			{ operation: undefined },
			{ status: 'submitted' },
			{ status: 'failed' },
			{ status: 'dispatching' },
		]) {
			client.submissionAttempt.mockResolvedValueOnce({ ...edgeAttempt, ...change })
			await run()
		}
		client.submissionAttempt.mockResolvedValueOnce({ ...chromeAttempt, publisherId: productId })
		await run()
		client.getStoreReleaseStatus.mockResolvedValueOnce({
			...report,
			stores: [{ store: 'edge', authorListing: { productId: projectId } }],
		})
		await run()
		expect(edge).not.toHaveBeenCalled()
		expect(chrome).not.toHaveBeenCalled()
		expect(client.reconcileSubmission).not.toHaveBeenCalled()
	})
	it('requires the exact Chrome or AMO version and ignores an older public version', async () => {
		client.submissionAttempt.mockResolvedValueOnce({ ...chromeAttempt, status: 'dispatching' })
		expect(await run()).toMatchObject({ status: 'submitted', observation: 'version_observed' })
		client.submissionAttempt.mockResolvedValueOnce({ ...chromeAttempt, version: '3' })
		expect((await run()).status).toBe('uncertain')
		client.submissionAttempt.mockResolvedValueOnce(chromeAttempt)
		chrome.mockResolvedValueOnce({ itemId, submittedState: 'UNKNOWN', submittedVersion: '2' })
		expect((await run()).status).toBe('uncertain')
		client.submissionAttempt.mockResolvedValueOnce(chromeAttempt)
		chrome.mockResolvedValueOnce({ itemId, publishedState: 'PUBLISHED', publishedVersion: '2' })
		expect((await run()).status).toBe('submitted')
		client.submissionAttempt.mockResolvedValue(firefoxAttempt)
		expect((await run()).status).toBe('uncertain')
		firefox.mockResolvedValueOnce({ guid, status: 'public', version: '2' })
		expect((await run()).status).toBe('submitted')
		expect(client.reconcileSubmission).toHaveBeenCalledTimes(3)
		expect(client.reconcileSubmission).toHaveBeenLastCalledWith({
			id: approvalId,
			evidence: { store: 'firefox', version: '2' },
		})
	})
	it('does not claim a transition after a race or a lost response', async () => {
		client.reconcileSubmission
			.mockResolvedValueOnce({ recorded: false })
			.mockRejectedValueOnce(new Error('secret'))
		expect((await run()).status).toBe('unconfirmed')
		expect((await run()).status).toBe('unconfirmed')
	})
})
