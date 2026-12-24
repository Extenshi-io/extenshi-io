import { isStoreItemId, STORE_LISTING_STORES, type StoreListingStore } from '@extenshi/contracts'
import {
	ChromeAPI,
	EdgeAPI,
	type EnvStoreCredentials,
	FirefoxAPI,
	readStoreCredentialsFromEnv,
} from '@extenshi/publisher'
import { z } from 'zod'
import { projectIdParam } from './input-fields.js'

export const storeReleaseInput = z
	.object({
		projectId: projectIdParam,
		localStores: z
			.array(z.enum(STORE_LISTING_STORES))
			.min(1)
			.max(3)
			.optional()
			.describe(
				'Also query these stores from this machine with the matching publish environment credentials. Defaults to saved observations only.',
			),
		edgeOperation: z
			.object({
				kind: z.enum(['upload', 'publish']).describe('Which Partner Center operation to read.'),
				id: z
					.string()
					.regex(/^[A-Za-z0-9_-]{1,128}$/)
					.describe('Operation id from the corresponding Edge upload or submission.'),
			})
			.strict()
			.optional()
			.describe('Required to check Edge directly. Include edge in localStores.'),
	})
	.strict()

type Input = z.infer<typeof storeReleaseInput>
export interface StoreRow {
	store: StoreListingStore
	authorListing: { itemIds: string[]; productId?: string } | null
}
export interface StoreReleaseReport {
	projectId: string
	revision: number
	stores: StoreRow[]
}

// Store APIs can include credentials, warnings or review URLs in error bodies.
// Project only status fields and never forward provider errors or raw responses.
export async function localObservation(
	{ store, authorListing }: StoreRow,
	operation: Input['edgeOperation'],
	selected?: EnvStoreCredentials,
) {
	const unknown = (reason: string) => ({ state: 'unknown', reason })
	const observed = () => ({ source: `local.${store}`, observedAt: new Date().toISOString(), ageSeconds: 0 })
	try {
		const ids = authorListing?.itemIds ?? []
		const credentials = selected ?? readStoreCredentialsFromEnv(process.env, [store])
		switch (store) {
			case 'chrome': {
				const account = credentials.chrome
				if (!account) return unknown('missing_credentials')
				if (
					!ids.includes(account.appId) ||
					!isStoreItemId(store, account.appId) ||
					!z.string().uuid().safeParse(account.publisherId).success
				)
					return unknown('target_mismatch')
				const info = await ChromeAPI.getExtensionInfo(account.appId, account)
				if (info.itemId !== account.appId) return unknown('target_mismatch')
				return {
					...observed(),
					itemId: info.itemId,
					upload: info.lastAsyncUploadState,
					submitted: { state: info.submittedState, version: info.submittedVersion },
					published: { state: info.publishedState, version: info.publishedVersion },
					warned: info.warned,
					takenDown: info.takenDown,
				}
			}
			case 'firefox': {
				const account = credentials.firefox
				if (!account) return unknown('missing_credentials')
				if (!ids.includes(account.addonGuid) || !isStoreItemId(store, account.addonGuid))
					return unknown('target_mismatch')
				const info = await FirefoxAPI.getAddonInfo(account.addonGuid, account.jwtIssuer, account.jwtSecret)
				if (info.guid !== account.addonGuid) return unknown('target_mismatch')
				return {
					...observed(),
					itemId: info.guid,
					addonState: z.string().max(100).parse(info.status),
					currentVersion: info.version === 'unknown' ? null : z.string().max(100).parse(info.version),
				}
			}
			case 'edge': {
				if (!operation) return unknown('operation_required')
				const account = credentials.edge
				if (!account) return unknown('missing_credentials')
				if (
					account.productId !== authorListing?.productId ||
					!z.string().uuid().safeParse(account.productId).success
				)
					return unknown('target_mismatch')
				const api = new EdgeAPI.EdgeAddonsAPI(account.clientId, account.apiKey)
				const info = await api.getOperationStatus(account.productId, operation.kind, operation.id)
				if (info.id !== operation.id) return unknown('target_mismatch')
				return {
					...observed(),
					productId: account.productId,
					operation: { ...operation, state: z.string().max(100).parse(info.status) },
				}
			}
		}
	} catch {
		return unknown('store_unavailable')
	}
}

/** Keep live answers separate. An old cached revision and a new job can describe different packages. */
export async function storeReleaseStatus(report: StoreReleaseReport, input: Input) {
	if (report.projectId !== input.projectId) throw new Error('Unexpected release status project.')
	const stores = await Promise.all(
		report.stores.map(async (row) => ({
			...row,
			local: input.localStores?.includes(row.store) ? await localObservation(row, input.edgeOperation) : null,
		})),
	)
	return { ...report, stores }
}
