import { z } from 'zod'
import type { Bff } from './bff.js'
import { storeCredentialsFor } from './publish.js'
import { localObservation, storeReleaseInput } from './store-release-status.js'
import { accountDigest } from './submission-approval.js'

export const reconcileInput = z
	.object({
		approvalId: z
			.string()
			.uuid()
			.describe('One approval ID returned by publish_extension for the interrupted store.'),
	})
	.strict()

const attemptSchema = z.object({
	id: z.string().uuid(),
	status: z.enum(['dispatching', 'uncertain', 'submitted', 'failed']),
	projectId: z.string().uuid(),
	store: z.enum(['chrome', 'firefox', 'edge']),
	targetId: z.string().min(1),
	version: z.string().min(1).max(100),
	accountDigest: z.string().regex(/^[a-f0-9]{64}$/),
	publisherId: z.string().uuid().nullable(),
	operation: storeReleaseInput.shape.edgeOperation,
})
type Attempt = z.infer<typeof attemptSchema>
export type EdgeOperation = NonNullable<Attempt['operation']>
export type SubmissionEvidence =
	| { store: 'chrome' | 'firefox'; version: string }
	| { store: 'edge'; operation: EdgeOperation; state: 'Succeeded' | 'Failed' }

async function observe(attempt: Attempt, client: Pick<Bff, 'getStoreReleaseStatus'>) {
	const { store, targetId, projectId, operation } = attempt
	if (store === 'edge' && (!operation || attempt.status !== 'uncertain'))
		return { reason: 'operation_unavailable' }
	const credentials = storeCredentialsFor(store === 'firefox' ? targetId : undefined, process.env, [store])
	const target =
		store === 'chrome'
			? credentials.chrome?.appId
			: store === 'firefox'
				? credentials.firefox?.addonGuid
				: credentials.edge?.productId
	if (
		target !== targetId ||
		(store === 'chrome' && credentials.chrome?.publisherId !== attempt.publisherId) ||
		accountDigest(store, credentials) !== attempt.accountDigest
	)
		return { reason: 'account_or_target_mismatch' }
	const report = await client.getStoreReleaseStatus({ projectId })
	const row = report.stores.find((r) => r.store === store)
	if (report.projectId !== projectId || !row) return { reason: 'target_mismatch' }
	return localObservation(row, operation, credentials)
}

// Missing or older versions never prove that a submission failed. A version
// match only guards against a duplicate, it cannot authenticate the ZIP.
function evidenceFor(
	attempt: Attempt,
	local: Awaited<ReturnType<typeof observe>>,
): SubmissionEvidence | null {
	const { store, version } = attempt
	if ('reason' in local) return null
	if (
		store === 'chrome' &&
		'published' in local &&
		((local.published.version === version && local.published.state === 'PUBLISHED') ||
			(local.submitted.version === version &&
				['PENDING_REVIEW', 'STAGED', 'PUBLISHED'].includes(local.submitted.state ?? '')))
	)
		return { store, version }
	if (store === 'firefox' && 'currentVersion' in local && local.currentVersion === version)
		return { store, version }
	if (store === 'edge' && 'operation' in local && attempt.operation) {
		const { state } = local.operation
		if (state === 'Failed' || (state === 'Succeeded' && attempt.operation.kind === 'publish'))
			return { store, operation: attempt.operation, state }
	}
	return null
}

export async function reconcileStoreSubmission(
	{ approvalId }: z.infer<typeof reconcileInput>,
	client: Pick<Bff, 'submissionAttempt' | 'getStoreReleaseStatus' | 'reconcileSubmission'>,
) {
	const attempt = attemptSchema.parse(await client.submissionAttempt({ id: approvalId }))
	if (attempt.id !== approvalId) throw new Error('Unexpected submission attempt.')
	const { store, status, version } = attempt
	const summary = { approvalId, store, version, status }
	if (status === 'submitted' || status === 'failed')
		return {
			...summary,
			nextStep: 'Check the current store and approval status. Never reuse this permission.',
		}
	const local = await observe(attempt, client).catch(() => ({ reason: 'credentials_or_store_unavailable' }))
	const evidence = evidenceFor(attempt, local)
	if (!evidence)
		return {
			...summary,
			reason: 'reason' in local ? local.reason : 'inconclusive',
			nextStep: 'Dispatch remains blocked. Check the store dashboard and reconcile later.',
		}
	const recorded = await client.reconcileSubmission({ id: approvalId, evidence }).catch(() => null)
	if (recorded?.recorded !== true)
		return {
			...summary,
			status: 'unconfirmed',
			nextStep: 'Check get_approval before taking further action. No retry was made.',
		}
	if (evidence.store === 'edge' && evidence.state === 'Failed')
		return {
			...summary,
			status: 'failed',
			observation: 'operation_failed',
			nextStep:
				'Verify the failure in Partner Center. Request fresh owner approval without approval_ids for this store only.',
		}
	return {
		...summary,
		status: 'submitted',
		observation: store === 'edge' ? 'publish_succeeded' : 'version_observed',
		nextStep: 'Do not resubmit. Check store review and public availability separately.',
	}
}
