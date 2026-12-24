import { isStoreItemId, STORE_LISTING_STORES } from '@extenshi/contracts'
import { UserError } from 'fastmcp'
import { z } from 'zod'
import type { Bff } from './bff.js'
import { projectIdParam } from './input-fields.js'
import { type StoreCredentials, storeCredentialsFor, validateStoreCredentials } from './publish.js'
import { checkPublishAccess } from './publish-access.js'
import type { StoreRow } from './store-release-status.js'
import type { TestingDeps } from './testing-tools.js'

const localPath = z.string().min(1).max(2048)
const target = z
	.object({
		store: z.enum(STORE_LISTING_STORES).describe('One submission target.'),
		artifactPath: localPath.describe('ZIP, Firefox XPI or extenshi-packages.json inside this workspace.'),
		listingPath: localPath
			.optional()
			.describe(
				'Check this listing draft against the recorded listing digest. Use AMO.md or AMO listing JSON for Firefox.',
			),
		screenshotsDir: localPath
			.optional()
			.describe(
				'Check this extenshi screenshots directory including screenshots.json and the PNGs for this store.',
			),
		sourcePath: localPath.optional().describe('Firefox reviewer source archive, for example amo-source.zip.'),
		buildInstructionsPath: localPath
			.optional()
			.describe('Firefox build instructions, for example BUILD.md from extenshi amo-source.'),
	})
	.strict()
export const prepareInput = z
	.object({
		projectId: projectIdParam,
		targets: z
			.array(target)
			.min(1)
			.max(3)
			.refine((rows) => new Set(rows.map((t) => t.store)).size === rows.length, 'Choose each store once.')
			.describe(
				'One package and optional local materials per store. Missing local materials use the recorded release evidence.',
			),
		checkCredentials: z
			.boolean()
			.default(true)
			.describe(
				'Validate matching local credentials with the store. False skips these requests and leaves readiness unconfirmed.',
			),
	})
	.strict()

type Target = z.infer<typeof target>
type Input = z.infer<typeof prepareInput>
type Store = Target['store']
export type InspectSubmission = (options: Target & { cwd: string }) => Promise<{
	version: string
	artifactDigest: string
	manifestDigest: string
	geckoId?: string
	listingDigest?: string
	previews?: { locales: string[]; count: number; digest: string }
	sourceDigest?: string
	buildInstructionsDigest?: string
	blockers: string[]
	warnings: string[]
}>

const manualSteps: Record<Store, string[]> = {
	chrome: [
		'Confirm the publisher, listing, Privacy practices, distribution and rollout in the Chrome Web Store Dashboard.',
	],
	firefox: [
		'Confirm the AMO agreement, license, data collection declarations and review notes.',
		'Check whether any bundled or transpiled code needs sources. Reproduce the build from the reviewer archive and instructions.',
	],
	edge: [
		'Create the first submission in Partner Center if needed. Confirm product ownership, listings and certification notes there. An accepted key alone cannot prove product access.',
	],
}

const readinessSchema = z.object({
	projectId: z.string().uuid(),
	revision: z.number().int().nonnegative(),
	ready: z.boolean(),
	ciVerified: z.boolean(),
	blockers: z.array(z.string()),
	warnings: z.array(z.object({ code: z.string() })).optional(),
	release: z
		.object({
			browser: z.enum(STORE_LISTING_STORES),
			version: z.string(),
			artifactDigest: z.string(),
			manifestDigest: z.string(),
			listingDigest: z.string().optional(),
			locales: z.array(z.string()).min(1),
		})
		.optional(),
	checks: z.array(z.object({ kind: z.string(), verification: z.string(), locale: z.string().nullable() })),
})

async function readiness(client: Pick<Bff, 'getReleaseReadiness'>, projectId: string, store: Store) {
	try {
		// Looking up the digest itself would let an older package select a superseded release.
		const result = readinessSchema.parse(await client.getReleaseReadiness({ projectId, browser: store }))
		return result.projectId === projectId ? result : 'READINESS_UNAVAILABLE'
	} catch (error) {
		return error instanceof Error && error.message.includes('PROJECT_PREMIUM_REQUIRED')
			? 'PROJECT_PREMIUM_REQUIRED'
			: 'READINESS_UNAVAILABLE'
	}
}

function localTarget(
	store: Store,
	listing: StoreRow['authorListing'],
	geckoId?: string,
	selected?: StoreCredentials,
) {
	try {
		const credentials = selected ?? storeCredentialsFor(undefined, process.env, [store])
		const id = credentials.chrome?.appId ?? credentials.edge?.productId ?? credentials.firefox?.addonGuid
		if (!id) return { error: 'CREDENTIALS_MISSING' } as const
		if (store === 'edge') {
			if (!z.string().uuid().safeParse(id).success || id !== listing?.productId)
				return { error: 'TARGET_MISMATCH' } as const
		} else {
			if (
				!listing?.itemIds.includes(id) ||
				!isStoreItemId(store, id) ||
				(store === 'firefox' && geckoId !== id)
			)
				return { error: 'TARGET_MISMATCH' } as const
			if (store === 'chrome' && !z.string().uuid().safeParse(credentials.chrome?.publisherId).success)
				return { error: 'INVALID_PUBLISHER_ID' } as const
		}
		return { id, credentials } as const
	} catch {
		return { error: 'CREDENTIALS_UNREADABLE' } as const
	}
}

function compareRelease(
	status: Awaited<ReturnType<typeof readiness>>,
	store: Store,
	revision: number,
	files: Awaited<ReturnType<InspectSubmission>> | null,
	blockers: string[],
	warnings: string[],
) {
	const release = typeof status === 'string' ? undefined : status.release
	if (typeof status === 'string') blockers.push(status)
	else {
		if (status.revision !== revision) blockers.push('WORKSPACE_CHANGED')
		blockers.push(...status.blockers)
		warnings.push(...(status.warnings ?? []).map((w) => w.code))
		if (!status.ready && !status.blockers.length) blockers.push('RELEASE_NOT_READY')
		if (!release) blockers.push('RELEASE_NOT_RECORDED')
		else if (files) {
			if (release.browser !== store || release.artifactDigest !== files.artifactDigest)
				blockers.push('PACKAGE_MISMATCH')
			if (release.version !== files.version || release.manifestDigest !== files.manifestDigest)
				blockers.push('MANIFEST_MISMATCH')
			if (files.listingDigest && files.listingDigest !== release.listingDigest)
				blockers.push('LISTING_MISMATCH')
			for (const locale of release.locales) {
				if (files.previews && !files.previews.locales.includes(locale))
					blockers.push(`SCREENSHOTS_MISSING:${locale}`)
				for (const kind of ['listing', 'screenshots'])
					if (
						!status.checks.some((c) => c.kind === kind && c.locale === locale && c.verification === 'passed')
					)
						blockers.push(`EVIDENCE_REQUIRED:${kind}:${locale}`)
			}
		}
	}
	return release
}

interface Dependencies {
	client: Pick<Bff, 'getStoreReleaseStatus' | 'getReleaseReadiness'>
	testing: TestingDeps
	bffUrl: string
	apiKey: string | null
	selected?: StoreCredentials
}

export async function prepareStoreSubmission(input: Input, deps: Dependencies) {
	const { projectId, targets } = input
	const { client, testing, bffUrl, apiKey } = deps
	const inspect = (await testing.load()).inspectSubmissionFiles
	if (!inspect)
		throw new UserError('Install @extenshi/cli 0.81.0 or later alongside @extenshi/mcp and restart.')
	const report = await client.getStoreReleaseStatus({ projectId })
	if (report.projectId !== projectId) throw new UserError('Unexpected release status project.')
	const results = []
	// Inspect one archive at a time to bound memory and keep a bad package local to its store.
	for (const selection of targets) {
		const { store } = selection
		const listing = report.stores.find((row) => row.store === store)?.authorListing ?? null
		const files = await inspect({ ...selection, cwd: testing.cwd }).catch(() => null)
		const blockers = files ? [...files.blockers] : ['INVALID_PACKAGE']
		const warnings = files ? [...files.warnings] : []
		const status = await readiness(client, projectId, store)
		const release = compareRelease(status, store, report.revision, files, blockers, warnings)

		const account = files ? localTarget(store, listing, files.geckoId, deps.selected) : null
		let credentials = 'not_checked'
		let access = 'not_checked'
		if (account?.error) blockers.push(account.error)
		else if (account?.id && !blockers.includes('WORKSPACE_CHANGED')) {
			const gate = await checkPublishAccess({ bffUrl, apiKey, storeIds: { [store]: account.id } })
			access = !gate.allowed ? 'denied' : gate.confirmed ? 'confirmed' : 'unknown'
			if (access !== 'confirmed') blockers.push(gate.allowed ? 'ACCESS_UNCONFIRMED' : 'ACCESS_DENIED')
			if (input.checkCredentials && gate.confirmed) {
				const checks = await validateStoreCredentials([store], account.credentials).catch(() => [])
				credentials = checks[0]?.valid ? 'valid' : 'unconfirmed'
			}
			if (credentials !== 'valid') blockers.push('CREDENTIALS_UNCONFIRMED')
		}
		results.push({
			store,
			readyForReview: blockers.length === 0,
			blockers: [...new Set(blockers)],
			warnings: [...new Set(warnings)],
			targetId: account?.id ?? null,
			credentials,
			access,
			package: files
				? {
						version: files.version,
						artifactDigest: files.artifactDigest,
						manifestDigest: files.manifestDigest,
					}
				: null,
			release: release ?? null,
			releaseChecks: typeof status === 'string' ? null : status.checks,
			ciVerified: typeof status === 'string' ? null : status.ciVerified,
			materials: {
				listing: selection.listingPath ? (files?.listingDigest ?? null) : 'recorded_evidence_only',
				screenshots: selection.screenshotsDir ? (files?.previews ?? null) : 'recorded_evidence_only',
				sourceDigest: files?.sourceDigest ?? null,
				buildInstructionsDigest: files?.buildInstructionsDigest ?? null,
			},
			manualSteps: manualSteps[store],
		})
	}
	return {
		projectId,
		revision: report.revision,
		submitted: false,
		readyForReview: results.every((r) => r.readyForReview),
		stores: results,
	}
}
