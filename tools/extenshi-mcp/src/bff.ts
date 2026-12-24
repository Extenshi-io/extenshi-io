/**
 * Thin tRPC client for the public catalog BFF (`bff.extenshi.io`).
 *
 * The BFF tRPC server is configured WITHOUT a data transformer (no superjson),
 * so this client must match — plain JSON over the wire. We type the proxy as
 * `any` on purpose: catalog-api emits no `.d.ts`, so the BFF↔API type chain
 * can't be imported reliably across a published-package boundary. The runtime
 * proxy builds the procedure path from property access regardless of types.
 *
 * Every call carries `Authorization: Bearer <ek_…>`. Today the BFF read
 * procedures are anonymous, but they are moving to mandatory key-enforcement
 * (no anonymous data access) — sending the key now is forward-compatible and
 * needs no client change when enforcement lands.
 */

import { createTRPCClient, httpBatchLink } from '@trpc/client'
import { PAY_OPERATIONS, type PayBff, payWireInput } from './pay.js'

type AnyTRPCClient = any

/** One credit pool as reported by `getApiCallerBalance`. */
export interface CreditPool {
	/** Total calls this pool can still fund (free grant + purchased) — the single number that gates a call. */
	remaining: number
	/** The slice of `remaining` still coming from the one-time signup grant (always ≤ remaining). */
	freeRemaining: number
	freeGranted: number
	freeUsed: number
}

/** Read/scan/icon/inventory balances for the `ek_` key or remote-MCP identity. */
export interface ApiCallerBalance {
	read: CreditPool
	scan: CreditPool
	icon: CreditPool
	inventory: CreditPool
	billingUrl: string
}

/** A resolved store→catalog reference (`resolveExtensionRef`). */
export interface ExtensionRef {
	id: number
	store: 'CHROME' | 'FIREFOX' | 'EDGE'
}

export interface Bff extends PayBff {
	/**
	 * Create a project owned by this identity — the same service as the Dojo
	 * wizard. Idempotent per `idempotencyKey`. Requires project.write.
	 */
	createProject(input: import('@extenshi/contracts').AgentCreateProject): Promise<unknown>
	/** Owner decisions with status, suggested defaults and what each blocks. */
	getDecisions(input: { projectId: string }): Promise<unknown>
	/** Record a PROPOSAL; only the owner decides, in Dojo. Requires project.write. */
	proposeDecision(input: import('@extenshi/contracts').ProposeDecision): Promise<unknown>
	/**
	 * Record or replace one store listing of the project (planned / submitted /
	 * live), or remove it with `listing: null`. BFF ≥ 2026-11. Requires project.write.
	 */
	setStoreListing(input: import('@extenshi/contracts').SetStoreListing): Promise<unknown>
	importManifest(input: import('@extenshi/contracts').ManifestImport): Promise<unknown>
	getBrowserMatrix(input: { projectId: string }): Promise<unknown>
	getProjectWorkspace(input: { projectId: string }): Promise<unknown>
	diffProjectWorkspace(input: import('@extenshi/contracts').WorkspacePatch): Promise<unknown>
	patchProjectWorkspace(input: import('@extenshi/contracts').WorkspacePatch): Promise<unknown>
	recordProjectEvidence(
		input: Omit<import('@extenshi/contracts').Evidence, 'id' | 'recordedAt'>,
	): Promise<unknown>
	monitorRelease(input: {
		projectId: string
		store: 'chrome' | 'firefox' | 'edge'
		version?: string
		days?: number
	}): Promise<unknown>
	getStoreReleaseStatus(input: {
		projectId: string
	}): Promise<import('./store-release-status.js').StoreReleaseReport>
	getReleaseReadiness(input: {
		projectId: string
		browser?: 'chrome' | 'firefox' | 'edge'
		artifactDigest?: string
	}): Promise<unknown>
	connectionDiagnostics(): Promise<unknown>
	searchExtensions(input: Record<string, unknown>): Promise<unknown>
	getExtensionById(id: number): Promise<unknown>
	/** Paginated store user reviews for an extension (PII-free projection). */
	getReviews(input: Record<string, unknown>): Promise<unknown>
	getSecurityData(extensionId: number): Promise<unknown>
	getRiskSummary(extensionId: number): Promise<unknown>
	getSearchFacets(input: Record<string, unknown>): Promise<unknown>
	getStats(): Promise<unknown>
	/** Catalog-wide extended facets (manifest / permissions / risk / freshness …), cached server-side. */
	getExtendedFilterFacets(): Promise<unknown>
	/** Catalog-wide category tree with per-category counts. */
	getCategoryTree(): Promise<unknown>
	/** This caller's credit balances across all pools. FREE — never spends a read credit. */
	getApiCallerBalance(): Promise<ApiCallerBalance>
	/** Only a local developer key may propose. Review and execution stay in Dojo. */
	proposeRegressionFix(input: Record<string, unknown>): Promise<unknown>
	/** Local only. Propose a store action or consume its grant at dispatch. */
	storeSubmission(input: {
		submission: import('./submission-approval.js').Submission
		approvalId?: string
	}): Promise<unknown>
	reportSubmission(input: {
		id: string
		outcome: 'submitted' | 'uncertain'
		operation?: import('./reconcile-submission.js').EdgeOperation
	}): Promise<{ recorded: boolean }>
	rolloutControl(input: import('@extenshi/publisher').RolloutControl): Promise<unknown>
	rolloutStep(input: import('@extenshi/publisher').RolloutStep): Promise<unknown>
	confirmRollout(input: import('@extenshi/publisher').RolloutConfirmation): Promise<unknown>
	submissionAttempt(input: { id: string }): Promise<unknown>
	reconcileSubmission(input: {
		id: string
		evidence: import('./reconcile-submission.js').SubmissionEvidence
	}): Promise<{ recorded: boolean }>
	/** Read-only on either surface. Only the owner can decide in Dojo. */
	getApproval(input: { approvalId: string }): Promise<unknown>
	/**
	 * Resolve a public STORE extension id (from the store URL) to the numeric
	 * catalog id the read tools take. FREE — the read that follows is what's
	 * metered. Returns null when no catalog listing exists for it yet.
	 */
	resolveExtensionRef(input: {
		storeId: string
		store?: 'CHROME' | 'FIREFOX' | 'EDGE'
	}): Promise<ExtensionRef | null>
	/**
	 * Risk for MANY extensions addressed by store id, in ONE metered read.
	 * Cluster-resolved server-side, so each row describes the same listing the
	 * extension page renders. Capped at 40 extensions per call for metered
	 * callers — the BFF rejects a larger batch with a message naming the limit.
	 */
	getSecuritySummaryBatch(input: {
		extensions: Array<{ storeId: string; store: 'CHROME' | 'FIREFOX' | 'EDGE' }>
	}): Promise<unknown>
	/**
	 * The caller's OWN extension projects. FREE — credits pay for catalog data
	 * about other people's extensions, never for reading your own work.
	 */
	listMyProjects(): Promise<unknown>
	/**
	 * One own project as state an agent can act on: chosen extension types, the
	 * manifest.json that project produces per browser, live hosted URLs, and an
	 * index of saved tool state. FREE, same reasoning. `includeToolStates` inlines
	 * named payloads; without it the response lists what exists and how big.
	 */
	getMyProjectState(input: {
		projectId: string
		includeToolStates?: string[]
		/** `summary` (BFF ≥ 2026-10): manifest bodies become digest + keys. An older BFF ignores it. */
		manifests?: 'full' | 'summary'
	}): Promise<unknown>
	/**
	 * The starter extension one own project produces, as files — the same set the
	 * site commits and packs into its download. FREE, same reasoning. One browser
	 * per call: the manifests differ between them and the rest does not.
	 */
	getMyProjectScaffold(input: { projectId: string; browser?: string }): Promise<unknown>
	listPrivacyPolicyVersions(input: { projectId: string }): Promise<unknown>
	getPrivacyPolicyVersion(input: { projectId: string; versionNumber: number }): Promise<unknown>
	publishPrivacyPolicy(input: { projectId: string; bodyMarkdown?: string; kind?: string }): Promise<unknown>
	updatePrivacyPolicyWithAi(input: { projectId: string }): Promise<unknown>
	/**
	 * Create (or ROTATE) the per-project CI evidence ingest secret. The
	 * plaintext is shown once and belongs in the repository's Actions secrets.
	 */
	createCiIngestSecret(input: { projectId: string }): Promise<unknown>
	revokeCiIngestSecret(input: { projectId: string }): Promise<unknown>
	/** Register a project's homepage/support URL (HTTPS, reachable, hashed). */
	upsertHostedPage(input: { projectId: string; kind: string; url: string }): Promise<unknown>
	/** Re-fetch and compare: verified | changed | unreachable per kind. */
	verifyHostedArtifact(input: { projectId: string; kind: string }): Promise<unknown>
	/** Forget a registration (a project moving off a URL needs a real delete). */
	removeHostedPage(input: { projectId: string; kind: string }): Promise<unknown>
	listHostedPages(input: { projectId: string }): Promise<unknown>
	/** Publish (create or update) the project's landing page on page.extenshi.io. */
	publishLandingPage(input: {
		projectId: string
		form: Record<string, unknown>
		registerAsHomepage?: boolean
	}): Promise<unknown>
	getLandingPage(input: { projectId: string }): Promise<unknown>
	unpublishLandingPage(input: { projectId: string }): Promise<unknown>
	/** Schema-v2 homepage drafted from project state: {form, sources, todos, problems, previewUrl}. Writes nothing. */
	draftLandingPage(input: {
		projectId: string
		storeUrls?: { chrome?: string; firefox?: string; edge?: string }
		accentColor?: string
	}): Promise<unknown>
	/** Render exactly as publish would (validation, Pay offers, canonical) without writing. */
	previewLandingPage(input: {
		projectId: string
		form: Record<string, unknown>
		locale?: string
	}): Promise<unknown>
	listLandingVersions(input: { projectId: string }): Promise<unknown>
	/** Publish an earlier version's form as a new version. */
	rollbackLandingPage(input: {
		projectId: string
		versionNumber: number
		registerAsHomepage?: boolean
	}): Promise<unknown>
	/** Custom domain: records to set, verification state, next step. */
	getCustomDomain(input: { projectId: string }): Promise<unknown>
	setCustomDomain(input: { projectId: string; hostname: string }): Promise<unknown>
	verifyCustomDomain(input: { projectId: string }): Promise<unknown>
	removeCustomDomain(input: { projectId: string }): Promise<unknown>
	/** The hosted install instructions page (it. 10 T8): state, URL and the saved form. */
	getInstructionsPage(input: { projectId: string }): Promise<unknown>
	/** Publish the install instructions (the saved form when `input` is omitted). */
	publishInstructions(input: { projectId: string; input?: Record<string, unknown> }): Promise<unknown>
	setInstructionsEnabled(input: { projectId: string; enabled: boolean }): Promise<unknown>
	/** Every uninstall form and welcome page of the project: translatable fields and per-language status. */
	getPageTranslations(input: { projectId: string }): Promise<unknown>
	/** Save one language of one page (text by field path; the server records the source text). */
	setPageTranslations(input: {
		projectId: string
		surface: 'uninstall' | 'welcome' | 'instructions' | 'feedback'
		publicCode: string
		locale: string
		translations: Record<string, string>
		proposedBy?: string
	}): Promise<unknown>
	/** The project's uninstall surveys: id, URL, enabled, primary, responses (uninstallFeedback.agentListForms). */
	listUninstallForms(input: { projectId: string }): Promise<unknown>
	/** One survey: config, `updatedAt`, heading + its source, translation status. */
	getUninstallForm(input: { projectId: string; formId: string }): Promise<unknown>
	/** A new survey under the Dojo limit, with optional first settings; dryRun / idempotencyKey. Requires hosted.write. */
	createUninstallForm(input: {
		projectId: string
		name?: string
		config?: Record<string, unknown>
		dryRun?: boolean
		idempotencyKey?: string
		confirmPrivacyChange?: boolean
		proposedBy?: string
	}): Promise<unknown>
	/** Partial update with dryRun / expectedUpdatedAt / idempotencyKey. Requires hosted.write. */
	updateUninstallForm(input: {
		projectId: string
		formId: string
		patch: Record<string, unknown>
		expectedUpdatedAt?: string
		dryRun?: boolean
		idempotencyKey?: string
		confirmPrivacyChange?: boolean
		proposedBy?: string
	}): Promise<unknown>
	/** The survey's discounted offer: settings + revision, blockers, the project's plans, counts. */
	getUninstallOffer(input: { projectId: string; formId: string }): Promise<unknown>
	/** Set the whole offer; dryRun checks it. Requires pay.write; the connector proposes, a key saves. */
	updateUninstallOffer(input: {
		projectId: string
		formId: string
		expectedRevision: number
		status: 'draft' | 'active' | 'paused'
		reasons: string[]
		items: Array<{ sku: string; percentOff: number }>
		discountDuration: 'first_payment' | 'forever'
		claimTtlHours: number
		maxRedemptions: number | null
		dryRun?: boolean
	}): Promise<unknown>
	/** The page and after-submit screens in one language; records nothing. */
	previewUninstallForm(input: { projectId: string; formId: string; locale?: string }): Promise<unknown>
	/** Survey answers, newest first, with reason/version breakdowns (uninstallFeedback.agentListResponses). */
	listUninstallResponses(input: {
		projectId: string
		formId: string
		version?: string
		since?: string
		until?: string
		cursor?: string
		take?: number
	}): Promise<unknown>
	/** The project's feedback forms: id, URL, enabled, primary, responses (feedbackForm.agentListForms). */
	listFeedbackForms(input: { projectId: string }): Promise<unknown>
	/** One feedback form: config, `updatedAt`, heading + its source, translation status. */
	getFeedbackForm(input: { projectId: string; formId: string }): Promise<unknown>
	/** A new feedback form under the Dojo limit, with optional first settings. Requires hosted.write. */
	createFeedbackForm(input: {
		projectId: string
		name?: string
		config?: Record<string, unknown>
		dryRun?: boolean
		idempotencyKey?: string
		confirmPrivacyChange?: boolean
		proposedBy?: string
	}): Promise<unknown>
	/** Partial update with dryRun / expectedUpdatedAt / idempotencyKey. Requires hosted.write. */
	updateFeedbackForm(input: {
		projectId: string
		formId: string
		patch: Record<string, unknown>
		expectedUpdatedAt?: string
		dryRun?: boolean
		idempotencyKey?: string
		confirmPrivacyChange?: boolean
		proposedBy?: string
	}): Promise<unknown>
	/** The page and thank-you screens in one language; records nothing. */
	previewFeedbackForm(input: { projectId: string; formId: string; locale?: string }): Promise<unknown>
	/** Answers, newest first, with category / source / version breakdowns (feedbackForm.agentListResponses). */
	listFeedbackResponses(input: {
		projectId: string
		formId: string
		category?: string
		source?: string
		version?: string
		since?: string
		until?: string
		cursor?: string
		take?: number
	}): Promise<unknown>
	/** Where a name appears across the project's hosted text, with the tool that fixes each field. */
	findBrandMentions(input: { projectId: string; terms: string[] }): Promise<unknown>
	/**
	 * Translated copies of the hosted privacy policy / license terms (it. 13 T10
	 * L3): what the developer can translate (edited sections, own answers),
	 * languages, status per language and the translation URLs. The English
	 * version stays the binding text.
	 */
	getPrivacyPolicyTranslations(input: { projectId: string }): Promise<unknown>
	setPrivacyPolicyTranslations(input: {
		projectId: string
		locale: string
		translations: Record<string, string>
		sources?: Record<string, string>
	}): Promise<unknown>
	getLicenseTermsTranslations(input: { projectId: string }): Promise<unknown>
	setLicenseTermsTranslations(input: {
		projectId: string
		locale: string
		translations: Record<string, string>
		sources?: Record<string, string>
	}): Promise<unknown>
	/**
	 * The "License terms & refunds" questions as data, and a draft generated from
	 * answers the caller sends. project.read: neither reads saved answers or Pay
	 * state, and neither writes (BFF payLicenseTerms.agentGetQuestionnaire / agentDraft).
	 */
	getLicenseTermsQuestionnaire(input: { projectId: string }): Promise<unknown>
	draftLicenseTerms(input: { projectId: string; answers?: Record<string, unknown> }): Promise<unknown>
	/** The saved terms (pay.read): draft, published version, missing and owner-only answers. */
	getLicenseTerms(input: { projectId: string }): Promise<unknown>
	/** Save answers as the draft; identity answers stay the owner's (pay.write). */
	saveLicenseTermsDraft(input: {
		projectId: string
		input: Record<string, unknown>
		expectedDraftHash?: string
		dryRun?: boolean
		idempotencyKey?: string
	}): Promise<unknown>
	/** An owner approval to publish this draft (pay.write). */
	requestLicenseTermsPublication(input: {
		projectId: string
		draftHash: string
		alsoDecideSellerTerms?: boolean
	}): Promise<unknown>
	/** Direct publish: an API key with pay.legal.publish only. */
	publishLicenseTerms(input: { projectId: string; draftHash: string }): Promise<unknown>
	/** An earlier version back into the draft (pay.write). */
	restoreLicenseTermsVersion(input: { projectId: string; versionNumber: number }): Promise<unknown>
	/** Page, hash, paywall links and seller.terms checks (project.read). */
	verifyLicenseTermsLive(input: { projectId: string }): Promise<unknown>
	/**
	 * Upload one PNG/JPEG/WebP to the project's PUBLIC media store (the same one
	 * Dojo uploads use). The BFF re-checks magic bytes, strips metadata, enforces
	 * size/dimension/quota limits and returns a stable content-addressed URL.
	 */
	uploadProjectMedia(input: {
		projectId: string
		mime: 'image/png' | 'image/jpeg' | 'image/webp'
		dataBase64: string
	}): Promise<unknown>
	/**
	 * Custom HTML pilot: the pilot user's own `ek_` key with custom_html.write (state, uploads) or
	 * custom_html.publish (state, publish, back to the builder). `expected` is what the caller saw.
	 */
	getCustomHtml(input: { projectId: string }): Promise<unknown>
	uploadCustomHomepage(input: {
		projectId: string
		filename: string
		base64: string
		expected: number
	}): Promise<unknown>
	publishCustomHomepage(input: {
		projectId: string
		version: number
		hash: string
		host: string
		expected: number
	}): Promise<unknown>
	restoreHomepageBuilder(input: { projectId: string; expected: number }): Promise<unknown>
	uploadCustomWelcome(input: {
		projectId: string
		pageId: string
		filename: string
		base64: string
	}): Promise<unknown>
	publishCustomWelcome(input: {
		projectId: string
		pageId: string
		hash: string
		expected: string | null
	}): Promise<unknown>
	restoreWelcomeBuilder(input: { projectId: string; pageId: string; expected: string }): Promise<unknown>
}

/** Build a BFF client from a static `ek_…` key (stdio path). */
export function makeBff(bffUrl: string, apiKey: string): Bff {
	return makeBffWithAuth(bffUrl, () => `Bearer ${apiKey}`)
}

/**
 * Build a BFF client whose Authorization header is produced per request by
 * `authHeader` (may be async). The remote OAuth server uses this to mint a
 * fresh, short-lived genkan JWT for each call instead of holding a static key.
 * The provider returns the FULL header value (e.g. `Bearer eyJ…`).
 */
export function makeBffWithAuth(bffUrl: string, authHeader: () => string | Promise<string>): Bff {
	const client: AnyTRPCClient = createTRPCClient({
		links: [
			httpBatchLink({
				url: `${bffUrl}/api/trpc`,
				headers: async () => ({ authorization: await authHeader() }),
			}),
		],
	})

	// NB: the store router is mounted under `catalog` in the BFF appRouter
	// (routers/index.ts: `catalog: storeRouter`), NOT `store`. Security is `security`.
	const pay = Object.fromEntries(
		PAY_OPERATIONS.map(([method, , , procedure, mutation]) => [
			method,
			(input: Record<string, unknown>) => {
				const [router, action] = procedure.split('.')
				return client[router][action][mutation ? 'mutate' : 'query'](payWireInput(method, input))
			},
		]),
	) as unknown as PayBff
	return {
		...pay,
		createProject: (input) => client.devProject.agentCreateProject.mutate(input),
		getDecisions: (input) => client.devProject.agentGetDecisions.query(input),
		proposeDecision: (input) => client.devProject.agentProposeDecision.mutate(input),
		setStoreListing: (input) => client.devProject.agentSetStoreListing.mutate(input),
		importManifest: (input) => client.devProject.agentImportManifest.mutate(input),
		getBrowserMatrix: (input) => client.devProject.agentBrowserMatrix.query(input),
		getProjectWorkspace: (input) => client.devProject.agentGetWorkspace.query(input),
		diffProjectWorkspace: (input) => client.devProject.agentDiffWorkspace.mutate(input),
		patchProjectWorkspace: (input) => client.devProject.agentPatchWorkspace.mutate(input),
		recordProjectEvidence: (input) => client.devProject.agentRecordEvidence.mutate(input),
		monitorRelease: (input) => client.devProject.agentMonitorRelease.query(input),
		getStoreReleaseStatus: (input) => client.devProject.agentGetStoreReleaseStatus.query(input),
		getReleaseReadiness: (input) => client.devProject.agentReleaseReadiness.query(input),
		connectionDiagnostics: () => client.devProject.agentConnectionDiagnostics.query(),
		searchExtensions: (input) => client.catalog.searchExtensions.query(input),
		getExtensionById: (id) => client.catalog.getExtensionById.query({ id }),
		getReviews: (input) => client.catalog.getReviewsForExtension.query(input),
		getSecurityData: (extensionId) => client.security.getSecurityData.query({ extensionId }),
		getRiskSummary: (extensionId) => client.security.getRiskSummary.query({ extensionId }),
		getSearchFacets: (input) => client.catalog.getSearchFacets.query(input),
		getStats: () => client.catalog.getStats.query(),
		getExtendedFilterFacets: () => client.catalog.getExtendedFilterFacets.query(),
		getCategoryTree: () => client.catalog.getCategoryTree.query(),
		getApiCallerBalance: () => client.cli.getApiCallerBalance.query(),
		proposeRegressionFix: (input) => client.approval.proposeRegressionFix.mutate(input),
		storeSubmission: (input) => client.approval.storeSubmission.mutate(input),
		rolloutControl: (input) => client.approval.rolloutControl.mutate(input),
		rolloutStep: (input) => client.approval.rolloutStep.mutate(input),
		confirmRollout: (input) => client.approval.confirmRollout.mutate(input),
		submissionAttempt: (input) => client.approval.submissionAttempt.query(input),
		reconcileSubmission: (input) => client.approval.reconcileSubmission.mutate(input),
		reportSubmission: (input) => client.approval.reportSubmission.mutate(input),
		getApproval: (input) => client.approval.status.query({ id: input.approvalId }),
		resolveExtensionRef: (input) => client.catalog.resolveExtensionRef.query(input),
		getSecuritySummaryBatch: (input) => client.security.getSecuritySummaryBatch.query(input),
		listMyProjects: () => client.devProject.agentListProjects.query(),
		getMyProjectState: (input) => client.devProject.agentGetProjectState.query(input),
		getMyProjectScaffold: (input) => client.devProject.agentGetProjectScaffold.query(input),
		listPrivacyPolicyVersions: (input) => client.privacyPolicy.agentListVersions.query(input),
		getPrivacyPolicyVersion: (input) => client.privacyPolicy.agentGetVersion.query(input),
		publishPrivacyPolicy: (input) => client.privacyPolicy.agentPublish.mutate(input),
		updatePrivacyPolicyWithAi: (input) => client.privacyPolicy.agentUpdateWithAi.mutate(input),
		createCiIngestSecret: (input) => client.devProject.agentCreateCiIngestSecret.mutate(input),
		revokeCiIngestSecret: (input) => client.devProject.agentRevokeCiIngestSecret.mutate(input),
		upsertHostedPage: (input) => client.devProject.agentUpsertHostedPage.mutate(input),
		verifyHostedArtifact: (input) => client.devProject.agentVerifyHostedArtifact.mutate(input),
		removeHostedPage: (input) => client.devProject.agentRemoveHostedPage.mutate(input),
		listHostedPages: (input) => client.devProject.agentListHostedPages.query(input),
		publishLandingPage: (input) => client.devProject.agentPublishLandingPage.mutate(input as never),
		getCustomHtml: (input) => client.customHtml.agentState.query(input),
		uploadCustomHomepage: (input) => client.customHtml.agentUpload.mutate(input),
		publishCustomHomepage: (input) => client.customHtml.agentPublish.mutate(input),
		restoreHomepageBuilder: (input) => client.customHtml.agentBuilder.mutate(input),
		uploadCustomWelcome: (input) => client.customHtml.agentWelcomeUpload.mutate(input),
		publishCustomWelcome: (input) => client.customHtml.agentWelcomePublish.mutate(input),
		restoreWelcomeBuilder: (input) => client.customHtml.agentWelcomeBuilder.mutate(input),
		getLandingPage: (input) => client.devProject.agentGetLandingPage.query(input),
		unpublishLandingPage: (input) => client.devProject.agentUnpublishLandingPage.mutate(input),
		draftLandingPage: (input) => client.devProject.agentDraftLandingPage.query(input),
		previewLandingPage: (input) => client.devProject.agentPreviewLandingPage.mutate(input as never),
		listLandingVersions: (input) => client.devProject.agentListLandingVersions.query(input),
		rollbackLandingPage: (input) => client.devProject.agentRollbackLandingPage.mutate(input),
		getCustomDomain: (input) => client.devProject.agentGetCustomDomain.query(input),
		setCustomDomain: (input) => client.devProject.agentSetCustomDomain.mutate(input),
		verifyCustomDomain: (input) => client.devProject.agentVerifyCustomDomain.mutate(input),
		removeCustomDomain: (input) => client.devProject.agentRemoveCustomDomain.mutate(input),
		getInstructionsPage: (input) => client.devProject.agentGetInstructionsPage.query(input),
		publishInstructions: (input) => client.devProject.agentPublishInstructions.mutate(input as never),
		setInstructionsEnabled: (input) => client.devProject.agentSetInstructionsEnabled.mutate(input),
		getPageTranslations: (input) => client.devProject.agentGetPageTranslations.query(input),
		setPageTranslations: (input) => client.devProject.agentSetPageTranslations.mutate(input),
		listUninstallForms: (input) => client.uninstallFeedback.agentListForms.query(input),
		getUninstallForm: (input) => client.uninstallFeedback.agentGetForm.query(input),
		createUninstallForm: (input) => client.uninstallFeedback.agentCreateForm.mutate(input),
		updateUninstallForm: (input) => client.uninstallFeedback.agentUpdateForm.mutate(input),
		getUninstallOffer: (input) => client.uninstallFeedback.agentGetOffer.query(input),
		updateUninstallOffer: (input) => client.uninstallFeedback.agentUpdateOffer.mutate(input),
		previewUninstallForm: (input) => client.uninstallFeedback.agentPreviewForm.query(input),
		listUninstallResponses: (input) => client.uninstallFeedback.agentListResponses.query(input),
		listFeedbackForms: (input) => client.feedbackForm.agentListForms.query(input),
		getFeedbackForm: (input) => client.feedbackForm.agentGetForm.query(input),
		createFeedbackForm: (input) => client.feedbackForm.agentCreateForm.mutate(input),
		updateFeedbackForm: (input) => client.feedbackForm.agentUpdateForm.mutate(input),
		previewFeedbackForm: (input) => client.feedbackForm.agentPreviewForm.query(input),
		listFeedbackResponses: (input) => client.feedbackForm.agentListResponses.query(input),
		findBrandMentions: (input) => client.devProject.agentFindBrandMentions.query(input),
		getPrivacyPolicyTranslations: (input) => client.privacyPolicy.agentGetTranslations.query(input),
		setPrivacyPolicyTranslations: (input) => client.privacyPolicy.agentSetTranslations.mutate(input),
		getLicenseTermsTranslations: (input) => client.payLicenseTerms.getTranslations.query(input),
		setLicenseTermsTranslations: (input) => client.payLicenseTerms.setTranslations.mutate(input),
		getLicenseTermsQuestionnaire: (input) => client.payLicenseTerms.agentGetQuestionnaire.query(input),
		draftLicenseTerms: (input) => client.payLicenseTerms.agentDraft.mutate(input),
		getLicenseTerms: (input) => client.payLicenseTerms.get.query(input),
		saveLicenseTermsDraft: (input) => client.payLicenseTerms.saveDraft.mutate(input),
		requestLicenseTermsPublication: (input) => client.payLicenseTerms.requestPublication.mutate(input),
		publishLicenseTerms: (input) => client.payLicenseTerms.publish.mutate(input),
		restoreLicenseTermsVersion: (input) => client.payLicenseTerms.restoreVersion.mutate(input),
		verifyLicenseTermsLive: (input) => client.payLicenseTerms.verifyLive.query(input),
		uploadProjectMedia: (input) => client.devProject.agentUploadProjectMedia.mutate(input),
	}
}
