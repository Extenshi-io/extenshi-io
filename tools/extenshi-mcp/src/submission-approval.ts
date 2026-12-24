import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ChromeAPI, publishToStores, type StoreType, type UniversalPublishResult } from '@extenshi/publisher'
import { z } from 'zod'
import type { Bff } from './bff.js'
import { prepareStoreSubmission } from './prepare-submission.js'
import {
	loadFirefoxListing,
	type PublishArgs,
	PublishSetupError,
	requireReviewerNotesSupport,
	type StoreCredentials,
} from './publish.js'
import type { TestingDeps } from './testing-tools.js'
import { assertValidArtifact } from './validate-artifact.js'
import { assertInsideWorkspace, WorkspacePathError } from './workspace-path.js'

interface Dependencies {
	client: Pick<
		Bff,
		'getStoreReleaseStatus' | 'getReleaseReadiness' | 'getApproval' | 'storeSubmission' | 'reportSubmission'
	>
	projectId: string
	credentials: StoreCredentials
	apiKey: string
	bffUrl: string
	testing: TestingDeps
	approvalIds?: Partial<Record<StoreType, string>>
}

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const fileHash = (name: string) => sha(fs.readFileSync(name))
const response = z.object({
	approvalId: z.string().uuid(),
	claimed: z.boolean(),
	status: z.string(),
	approvalUrl: z.string().optional(),
	expiresAt: z.string().optional(),
})

/** All paths handed to the publisher refer to private copies, never the originals
 * that a rebuild could replace while the approval request is in flight. */
function snapshot(args: PublishArgs, store: StoreType, root: string, dir: string) {
	const copy = (file: string, label: string, maxMiB: number) => {
		const source = assertInsideWorkspace(file, root)
		const stat = fs.statSync(source)
		if (!stat.isFile() || stat.size > maxMiB * 1024 * 1024)
			throw new PublishSetupError('Invalid submission file or size.')
		const suffix = source.toLowerCase().endsWith('.tar.gz')
			? '.tar.gz'
			: source.toLowerCase().endsWith('.tar.bz2')
				? '.tar.bz2'
				: path.extname(source)
		const dest = path.join(dir, label + suffix)
		fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL)
		return dest
	}
	const artifactPath = copy(
		store === 'firefox' ? (args.firefoxArtifactPath ?? args.artifactPath) : args.artifactPath,
		'package',
		50,
	)
	try {
		assertValidArtifact(artifactPath)
	} catch {
		throw new PublishSetupError('Expected an extension archive.')
	}
	const extras = store === 'firefox' ? args.firefoxListing : undefined
	const listingPath = extras?.listingPath ? copy(extras.listingPath, 'listing', 2) : undefined
	const sourcePath = extras?.sourcePath ? copy(extras.sourcePath, 'source', 100) : undefined
	const screenshotsDir = extras?.screenshotsDir
		? assertInsideWorkspace(extras.screenshotsDir, root)
		: undefined
	if (screenshotsDir && fs.existsSync(path.join(screenshotsDir, 'screenshots.json')))
		assertInsideWorkspace(path.join(screenshotsDir, 'screenshots.json'), root)
	const firefox = extras
		? loadFirefoxListing({ ...extras, listingPath, sourcePath, screenshotsDir })
		: undefined
	if (firefox?.screenshotPaths) {
		if (firefox.screenshotPaths.length > 50) throw new PublishSetupError('Too many screenshots.')
		firefox.screenshotPaths = firefox.screenshotPaths.map((file, i) => copy(file, `preview-${i}`, 10))
	}
	return { artifactPath, listingPath, sourcePath, firefox }
}

export function accountDigest(store: StoreType, creds: StoreCredentials) {
	if (store === 'chrome' && creds.chrome)
		return sha(ChromeAPI.parseServiceAccountKey(creds.chrome.serviceAccountKey).clientEmail)
	if (store === 'firefox' && creds.firefox) return sha(creds.firefox.jwtIssuer)
	if (store === 'edge' && creds.edge) return sha(creds.edge.clientId)
	throw new PublishSetupError(`Missing credentials for ${store}.`)
}

function binding(
	args: PublishArgs,
	store: StoreType,
	deps: Dependencies,
	files: ReturnType<typeof snapshot>,
	report: Awaited<ReturnType<typeof prepareStoreSubmission>>,
) {
	const row = report.stores[0]
	if (!row.package || !row.targetId) throw new PublishSetupError('No verified submission target.')
	return {
		projectId: deps.projectId,
		store,
		targetId: row.targetId,
		accountDigest: accountDigest(store, deps.credentials),
		publisherId: store === 'chrome' ? (deps.credentials.chrome?.publisherId ?? null) : null,
		version: row.package.version,
		artifactDigest: row.package.artifactDigest,
		manifestDigest: row.package.manifestDigest,
		channel:
			store === 'chrome' ? (args.chromePublishType ?? 'default') : store === 'firefox' ? 'listed' : 'default',
		rollout: store === 'chrome' ? (args.chromeRolloutPercent ?? 'store-default') : 'store-default',
		releaseNotesDigest: args.releaseNotes ? sha(args.releaseNotes) : null,
		reviewerNotesDigest: args.reviewerNotes ? sha(args.reviewerNotes) : null,
		listingDigest: files.listingPath ? fileHash(files.listingPath) : null,
		sourceDigest: files.sourcePath ? fileHash(files.sourcePath) : null,
		screenshots: files.firefox?.screenshotPaths?.map(fileHash) ?? [],
		allowCreate: files.firefox?.allowCreate ?? false,
		replaceScreenshots: files.firefox?.replaceScreenshots ?? false,
		revision: report.revision,
		releaseEvidence: row.readyForReview ? 'verified' : 'local-only',
	}
}
export type Submission = ReturnType<typeof binding>

async function runStore(args: PublishArgs, store: StoreType, deps: Dependencies, dir: string) {
	const { credentials, client, projectId, testing } = deps
	const files = snapshot(args, store, testing.cwd, dir)
	const { artifactPath, sourcePath, listingPath } = files
	const selected = { [store]: credentials[store] }
	const report = await prepareStoreSubmission(
		{ projectId, targets: [{ store, artifactPath, sourcePath, listingPath }], checkCredentials: true },
		{ ...deps, testing: { ...testing, cwd: dir }, selected },
	)
	const row = report.stores[0]
	// Keep free local publishing available. Show the lack of Pro evidence
	// explicitly to the owner, never treat a transport error as a free project.
	if (!row.readyForReview && !(row.blockers.length === 1 && row.blockers[0] === 'PROJECT_PREMIUM_REQUIRED'))
		return { store, status: 'blocked', blockers: row.blockers, submitted: false }
	const submission = binding(args, store, deps, files, report)
	const approvalId = deps.approvalIds?.[store]
	let grant: z.infer<typeof response>
	try {
		grant = response.parse(await client.storeSubmission({ submission, approvalId }))
	} catch {
		if (!approvalId)
			return {
				store,
				status: 'unconfirmed',
				submitted: false,
				nextStep: 'Check your connection and request approval again.',
			}
		// If the claim response was lost, read its status once. Even a
		// dispatching row is never evidence that this caller won the claim.
		const last = await client.getApproval({ approvalId }).catch(() => null)
		const state = z
			.object({ approvalId: z.literal(approvalId), kind: z.literal('store.submit'), status: z.string() })
			.safeParse(last)
		return {
			store,
			approvalId,
			status: 'unconfirmed',
			lastStatus: state.success ? state.data.status : null,
			submitted: null,
			nextStep:
				'Check get_approval. For dispatching or uncertain, run reconcile_store_submission in the release profile. No upload was retried.',
		}
	}
	if (!approvalId || !grant.claimed || grant.approvalId !== approvalId || grant.status !== 'dispatching') {
		return {
			store,
			...grant,
			submitted: false,
			submission,
			...(grant.status === 'submitted' ? { alreadySubmitted: true } : {}),
			...(approvalId && (grant.status === 'approved' || grant.status === 'mismatch')
				? {
						blockers: ['APPROVAL_MISMATCH_OR_ALREADY_USED'],
						nextStep: 'Request a fresh approval without approval_ids if the inputs changed.',
					}
				: {}),
			...(['uncertain', 'dispatching'].includes(grant.status)
				? {
						nextStep:
							'Run reconcile_store_submission with this approvalId in the release profile. Check the store dashboard.',
					}
				: {}),
		}
	}
	// The claim is consumed even if the response is lost. No retry path
	// infers that an exception or an incomplete AMO submission wrote nothing.
	let outcome: 'submitted' | 'uncertain' = 'uncertain'
	let result: UniversalPublishResult['results'][StoreType]
	try {
		const published = await publishToStores({
			extensionId: submission.targetId,
			stores: [store],
			packagePaths: { [store]: artifactPath },
			storeConfigs:
				store === 'chrome' && credentials.chrome
					? {
							chrome: {
								...credentials.chrome,
								publishType: args.chromePublishType,
								deployPercentage: args.chromeRolloutPercent,
							},
						}
					: store === 'firefox' && credentials.firefox
						? { firefox: { ...credentials.firefox, ...files.firefox } }
						: selected,
			releaseNotes: args.releaseNotes,
			reviewerNotes: args.reviewerNotes,
			parallel: false,
		})
		result = published.results[store]
		if (
			(published.success && result?.success) ||
			(result && 'submitted' in result && result.submitted) ||
			(result?.store === 'firefox' && result.versionId !== undefined)
		)
			outcome = 'submitted'
	} catch {
		/* The store may have accepted the request. */
	}
	// Report only the last operation from this exact attempt. Never fall
	// back to an upload id when we have a publish id.
	const operation =
		result?.store === 'edge' && outcome === 'uncertain'
			? result.operationId
				? { kind: 'publish' as const, id: result.operationId }
				: result.uploadOperationId
					? { kind: 'upload' as const, id: result.uploadOperationId }
					: undefined
			: undefined
	const recorded = await client
		.reportSubmission({ id: approvalId, outcome, operation })
		.then((r) => r.recorded)
		.catch(() => false)
	return {
		store,
		approvalId,
		status: outcome,
		submitted: outcome === 'submitted' ? true : null,
		recorded,
		...(result?.store === 'edge'
			? { operationId: result.operationId, uploadOperationId: result.uploadOperationId }
			: {}),
		...(result?.store === 'chrome' ? { state: result.state, uploadState: result.uploadState } : {}),
		...(result?.store === 'firefox'
			? {
					versionId: result.versionId,
					steps: 'steps' in result ? result.steps.map(({ step, status }) => ({ step, status })) : undefined,
				}
			: {}),
		...(outcome === 'submitted' && !result?.success
			? { warning: 'Check incomplete submission steps in the store dashboard.' }
			: {}),
		...(outcome === 'uncertain' || !recorded
			? {
					nextStep:
						'Run reconcile_store_submission with this approvalId in the release profile. Check the store dashboard. Do not retry automatically.',
				}
			: {}),
	}
}

export async function publishArtifact(args: PublishArgs, deps: Dependencies) {
	const stores = args.stores ?? []
	if (args.firefoxListing && !stores.includes('firefox'))
		throw new PublishSetupError(
			'listing_path, source_path and screenshots_dir apply to Firefox (AMO); include firefox in stores.',
		)
	if (args.reviewerNotes?.trim()) requireReviewerNotesSupport()
	const results = []
	for (const store of stores) {
		const dir = fs.mkdtempSync(path.join(tmpdir(), 'extenshi-submit-'))
		try {
			results.push(
				await runStore({ ...args, reviewerNotes: args.reviewerNotes?.trim() || undefined }, store, deps, dir),
			)
		} catch (err) {
			if (stores.length === 1 && (err instanceof PublishSetupError || err instanceof WorkspacePathError))
				throw new PublishSetupError(err.message)
			results.push({
				store,
				status: 'unconfirmed',
				approvalId: deps.approvalIds?.[store],
				submitted: deps.approvalIds?.[store] ? null : false,
				nextStep:
					'Check the package, CLI, project and connection. If dispatch was requested, check get_approval and the store before retrying.',
			})
		} finally {
			fs.rmSync(dir, { recursive: true, force: true })
		}
	}
	return { submitted: results.length > 0 && results.every((r) => r.submitted === true), stores: results }
}
