/**
 * Transport-agnostic tool registry for the Extenshi MCP server.
 *
 * The SAME tool set must run over two transports:
 *   - stdio  (`index.ts`)  — local, single `ek_…` key from the environment.
 *   - remote (`http.ts`, in the sibling `@extenshi/mcp-server`) — Streamable
 *     HTTP behind OAuth; identity is per-request (an access token → userId).
 *
 * To keep ONE source of truth for what the tools do, every tool body here is
 * identity-agnostic: it resolves its catalog client / scan auth through the
 * injected `ToolDeps` instead of reaching for a module-global key. stdio passes
 * deps that ignore the call context and use the env key; the remote server
 * passes deps that read `context.session` (the validated OAuth identity).
 *
 * Capability gating: the remote connector deliberately exposes a SUBSET — the
 * catalog/project/policy/guidance tools. `scan_extension` and `publish_extension` need
 * the caller's LOCAL filesystem and LOCAL store credentials, which a hosted
 * server has no access to (and must never store) — so they are registered only
 * when the corresponding capability is present (stdio enables all four).
 * See internal-docs/plans/2026-06-25-claude-connector-directory.md §13 #1.
 *
 *   capability → tools
 *   ─────────────────────────────────────────────────────────────
 *   'read'    → search_extensions, get_extension, get_reviews,
 *               get_security, get_risk_by_store_ids, market_overview,
 *               list_my_projects, get_project_state, get_project_scaffold,
 *               list/get/publish/update privacy policy (hosted; Pro)
 *   'docs'    → get_development_guide, search_docs, get_skill, list_extension_templates, generate_icon_workflow,
 *               generate_welcome_page_workflow, generate_pin_guide, generate_landing_page,
 *               localize_workflow (free; no key)
 *   'scan'    → scan_extension             (local artifact; stdio only)
 *   'publish' → publish_extension          (local creds; stdio only)
 *
 * stdout is the MCP protocol channel for stdio — nothing here may write to it.
 */

import {
	type AgentCreateProject,
	agentCreateProjectSchema,
	agentEvidenceSchema,
	importManifestSchema,
	proposeDecisionSchema,
	setStoreListingSchema,
	workspacePatchSchema,
} from '@extenshi/contracts'
import { manageChromeRollout, rolloutInput } from '@extenshi/publisher'
import { type FastMCP, type FastMCPSessionAuth, type Tool, type ToolParameters, UserError } from 'fastmcp'
import { z } from 'zod'
import { zodToJsonSchema } from 'zod-to-json-schema'
import type { Bff } from './bff.js'
import type { BuildMapSummary } from './build-map-summary.js'
import type { BuildMapAgent } from './build-map-tools.js'
import { BUILD_MAP_UI } from './build-map-ui.js'
import { registerCustomHtmlTools } from './custom-html-tools.js'
import { buildDevelopmentGuide, GUIDE_SECTIONS, type GuideTool } from './development-guide.js'
import {
	DEFAULT_EXCERPT_CHARS,
	DocsError,
	getDocsIndex,
	MAX_EXCERPT_CHARS,
	MIN_EXCERPT_CHARS,
	searchDocs,
} from './docs.js'
import { registerFeedbackFormTools } from './feedback-form-tools.js'
import { renderIconWorkflow } from './icon-workflow.js'
import { projectIdParam } from './input-fields.js'
import { LANDING_LIMITS } from './landing-page.js'
import { LANDING_READ_SHAPE, shapeLandingRead } from './landing-read.js'
import {
	LANDING_FONTS,
	LANDING_SECTION_TYPES,
	LANDING_UI_DEFAULTS,
	LANDING_V2_LIMITS,
} from './landing-sections.js'
import { hostedLandingNextSteps, landingFormFromArgs, renderGenerateLandingPage } from './landing-workflow.js'
import { registerLicenseTermsTools } from './license-terms-tools.js'
import { renderLocalizeWorkflow } from './localize-workflow.js'
import { registerModuleTools } from './module-tools.js'
import { type CatalogTool, mvpParameters, mvpResearch, type SampleRequest } from './mvp-research.js'
import { PAY_OPERATIONS, paySchemas } from './pay.js'
import { PinGuideKitError } from './pin-guide-kit.js'
import { PIN_GUIDE_PARTS, renderPinGuide } from './pin-guide-tool.js'
import { prepareInput, prepareStoreSubmission } from './prepare-submission.js'
import { describePrivacyAiUpdate } from './privacy-ai-outcome.js'
import {
	checkInlineImage,
	PROJECT_MEDIA_MAX_BYTES,
	PROJECT_MEDIA_MIME_TYPES,
	ProjectMediaInputError,
	type ProjectMediaMime,
	readWorkspaceImage,
} from './project-media.js'
import { projectScaffold } from './project-scaffold.js'
import {
	amoCreateAllowed,
	type PublishArgs,
	PublishSetupError,
	storeCredentialsFor,
	validateStoreCredentials,
} from './publish.js'
import { checkPublishAccess } from './publish-access.js'
import { reconcileInput, reconcileStoreSubmission } from './reconcile-submission.js'
import { ScanError, scanArtifact } from './scan.js'
import { describeStoreConstraints, validateSearchFilters } from './search-filters.js'
import { canCaptureSessionTelemetry, reportableSessionId } from './session-telemetry.js'
import {
	DEFAULT_MARKET_TOP_N,
	MARKET_FACETS,
	MAX_MARKET_TOP_N,
	shapeExtension,
	shapeMarketOverview,
	shapeReviews,
	shapeSearch,
	shapeSecurity,
	shapeStoreRiskBatch,
} from './shape.js'
import { SKILL_NAMES, skillSummaries, skillText } from './skills.js'
import { storeReleaseInput, storeReleaseStatus } from './store-release-status.js'
import { publishArtifact } from './submission-approval.js'
import { captureError, captureEvent, classifyError } from './telemetry.js'
import { templateFilters } from './template-catalog.js'
import { renderExtensionTemplates } from './templates.js'
import { localTesting, registerTestingTools, type TestingDeps } from './testing-tools.js'
import { explicitDevelop, skillAllowed, type ToolPolicy, toolAllowed } from './tool-profiles.js'
import { registerUninstallFormTools } from './uninstall-form-tools.js'
import { renderCatalogPayload } from './untrusted.js'
import { knownUpdate } from './update-check.js'
import { renderWelcomeWorkflow } from './welcome-workflow.js'

// ── Public links (shared by tool bodies + server instructions) ──────────────

export const KEY_PAGE = 'https://dojo.extenshi.io/api-keys'
export const SIGNUP_PAGE = 'https://auth.extenshi.io/signup'
export const BILLING_PAGE = 'https://dojo.extenshi.io/billing'
export const HOSTED_PAGES_DOCS = 'https://docs.extenshi.io/developers/project-sync#hosted-pages-from-the-api'

// Every workspace write carries provenance; saying so up front saves the agent a
// failed first call on `provenance.toolVersion: Required`.
const PROVENANCE_HINT =
	' `provenance` is required: {source: "agent", observedAt: ISO-8601 timestamp, toolVersion: your client name and version}.'

export const MISSING_KEY_MESSAGE =
	"This tool needs an Extenshi API key, and you don't have one set up yet — " +
	"here's how to get going.\n\n" +
	'Getting started is free: no credit card required. Every account includes a ' +
	'one-time free allowance (10 catalog reads + 3 scans), so you can explore the ' +
	'catalog and run scans before paying for anything.\n\n' +
	`1. Create a free account at ${SIGNUP_PAGE}\n` +
	`2. Grab a key at ${KEY_PAGE}\n` +
	'3. Set it as the EXTENSHI_API_KEY environment variable in your MCP client ' +
	'config (or run `extenshi login`).\n\n' +
	'Tip: the `search_docs` tool is free and needs no key — use it any time to ' +
	'look up product docs and CLI commands.'

/**
 * The remote connector's counterpart of MISSING_KEY_MESSAGE. It signs in over
 * OAuth, so a rejected request means the sign-in lapsed — there is no key to find.
 */
export const RECONNECT_MESSAGE =
	'The Extenshi sign-in for this connection is missing, has expired or was revoked. ' +
	'Reconnect the Extenshi connector in your MCP client and sign in again; no API key is needed.'

/**
 * Max extensions `get_risk_by_store_ids` accepts per call.
 *
 * CROSS-PACKAGE SYNC POINT — nothing can import across it: this is a published
 * npm package, the enforcing code is `METERED_BATCH_MAX_EXTENSIONS` in
 * `catalog/catalog-bff/src/lib/metered-batch-cap.ts`. The BFF is the authority
 * (it rejects an over-cap metered batch); this constant only keeps the tool
 * schema and description honest so an agent is told the limit up front instead
 * of discovering it as a round-tripped error. Pinned by `tools.test.ts`.
 */
export const MAX_BATCH_EXTENSIONS = 40

export const SERVER_NAME = 'extenshi'

/**
 * How the caller signs in. The stdio package reads an `ek_…` API key; the remote
 * connector signs in over OAuth and has no key at all, so any text that sends the
 * user to find one is wrong there.
 */
export type McpAuth = 'api-key' | 'oauth'

/**
 * Shown to the model at `initialize`. It states what the tools return and what
 * the account can do — not how to work — and is kept short: directory review
 * reads this block in full, and a cut-off copy hides the end of it. The length
 * is pinned by a test.
 */
export const SERVER_INSTRUCTIONS =
	"Extenshi covers browser-extension development and operations: catalog and security data on other people's extensions, " +
	"and the signed-in developer's projects, hosted pages, Pay applications and privacy policy. " +
	'get_development_guide (free) returns the workflow, tools, services and documentation links; ' +
	'search_docs (free) returns current documentation and exact CLI flags. ' +
	'get_credit_balance reports credits; get_risk_by_store_ids covers 40 store IDs per read, and get_security costs three reads. ' +
	"list_my_projects returns the developer's projects (create_project adds one); get_project_state returns a project's configuration, including integration.file " +
	'(the integration.path content linking a repository), integration.unwired and buildMap. ' +
	'The build map (npx @extenshi/cli map) is one local page per project, where the author follows progress and makes choices; ' +
	'it is offered to them once, when work on the project begins (get_skill extension-build). ' +
	'get_decisions lists owner decisions (AMO add-on id, license, seller, pricing); propose_decision proposes a value, and the owner decides it in Dojo. ' +
	'Pay applications are separate from projects (list_pay_apps, create_pay_app) and need the pay.read / pay.write scopes; ' +
	'agreement and KYC happen in the browser, and only the publishable SDK key and the public verification key belong in extension code. ' +
	'Hosted privacy-policy tools need a Pro project: publish_privacy_policy updates the live public page; update_privacy_policy_with_ai only proposes. ' +
	'Registered tools prove neither account entitlements nor a completed release.'

/**
 * What happens to a payments or live-policy change made through the hosted connector (the owner approves it in
 * Dojo). A statement of fact, only for the OAuth transport: an `ek_` key acts directly.
 */
const CONNECTOR_APPROVAL_FACT =
	'Through this connector, payment, policy-publish and legal-translation changes are proposals; the owner approves them in Dojo, and get_approval returns the outcome.'

/**
 * The same changes made with an `ek_` key: the BFF applies them at once, because the owner handed out the key and
 * its scopes (internal-docs/plans/2026-10-12-mcp-pending-approvals.md, Q2). Said on the API-key transport too,
 * because both transports register these tools: on 2026-11-03 an agent on an API key read the connector's proposal
 * wording as its own behaviour, expected a proposal, and published a live policy.
 */
const API_KEY_DIRECT_FACT =
	'With an API key, payment, policy-publish and legal-translation changes apply at once; the hosted connector proposes them instead.'

/**
 * Appended to the descriptions of the tools whose connector call is a proposal. Each transport gets only the
 * sentence that is true for it: a proposal through OAuth, an immediate change with an `ek_` key.
 */
function approvalNote(oauth: boolean): string {
	return oauth
		? ' Through this connection the response is status pending_approval with an approvalId and approvalUrl, and nothing changes until the owner approves it in Dojo; get_approval returns the outcome.'
		: ' With this connection’s API key the change applies at once, without the owner’s approval; only the hosted connector (OAuth) turns it into a proposal.'
}

/** Pay tools whose hosted-connector call is proposed to the owner instead of applied. */
const APPROVAL_GATED_PAY = new Set<string>([
	'setPayEnabled',
	'upsertPayOffer',
	'archivePayApp',
	'archivePayOffer',
	'setPaySellerProfile',
	'setPayTrial',
])

/** Match initialize instructions to the same capabilities used for registration. */
export function getServerInstructions(
	capabilities: ReadonlySet<Capability>,
	auth: McpAuth = 'api-key',
	policy?: ToolPolicy,
): string {
	const noShip = policy?.noShip
		? ' Store submission and public build sharing are disabled on this connection.'
		: ''
	if (policy?.noShip || (policy?.profiles && !policy.profiles.has('all'))) {
		const has = (name: string) => toolAllowed(name, policy)
		const read = capabilities.has('read')
		return (
			[
				`Extenshi browser-extension profiles: ${policy.profiles ? [...policy.profiles].join(', ') : 'default'}.`,
				capabilities.has('docs') &&
					'get_development_guide lists this connection’s tools. get_skill and search_docs are free.',
				read &&
					'connection_diagnostics checks account access and credits. Registration alone does not grant access.',
				read &&
					has('market_overview') &&
					'search_extensions searches the catalog. get_reviews returns store reviews.',
				read &&
					auth !== 'oauth' &&
					has('plan_extension_mvp') &&
					'Use plan_extension_mvp with research.sourceId values from earlier reads to draft testable tasks for free.',
				read &&
					has('localize_workflow') &&
					'localize_workflow covers translations. list_feedback_forms lists project feedback forms.',
				read &&
					auth !== 'oauth' &&
					capabilities.has('publish') &&
					has('get_store_release_status') &&
					'Start with prepare_store_submission for a read-only release check. get_store_release_status separates submissions from publicly observed versions. Use monitor_release to compare observations around a public version.',
				read &&
					has('get_release_readiness') &&
					'get_release_readiness checks project evidence for a release.',
				read &&
					has('get_security') &&
					'get_risk_by_store_ids accepts 40 store IDs per read. get_security costs three reads.',
				read &&
					has('get_decisions') &&
					'get_project_state describes the project. The author is offered a build map once when work begins (get_skill extension-build).',
				read &&
					has('list_pay_apps') &&
					'Pay apps need pay.read or pay.write. Only public keys belong in extension code.',
				read && has('get_approval') && (auth === 'oauth' ? CONNECTOR_APPROVAL_FACT : API_KEY_DIRECT_FACT),
				capabilities.has('scan') && has('scan_extension') && 'scan_extension scans a local package.',
				capabilities.has('publish') &&
					has('publish_extension') &&
					'publish_extension requires store credentials, access and one Dojo approval per store for dispatch.',
			]
				.filter(Boolean)
				.join(' ') + noShip
		)
	}
	const local = [
		capabilities.has('scan') ? 'scan_extension' : null,
		capabilities.has('publish') ? 'publish_extension' : null,
	].filter(Boolean)
	return (
		SERVER_INSTRUCTIONS +
		(local.length
			? ` This connection exposes ${local.join(' and ')} for local artifacts; they need credentials and publishing access.`
			: ' This connection has no local artifact scan or store-publishing tool; the local stdio server and the CLI provide those stages.') +
		(auth === 'api-key' ? ` ${API_KEY_DIRECT_FACT} API keys for the local package: ${KEY_PAGE}.` : '') +
		(auth === 'oauth' ? ` ${CONNECTOR_APPROVAL_FACT}` : '')
	)
}

// ── Injected dependencies ───────────────────────────────────────────────────

/** Which tool groups to register on this transport. */
export type Capability = 'read' | 'docs' | 'scan' | 'publish'

/**
 * Minimal structural view of a FastMCP tool-execute context. The real context
 * (passed by FastMCP to `execute`) carries more (`reportProgress`, `log`, …);
 * we only need `session` for per-request identity resolution. Extra props are
 * fine — this is a structural supertype.
 */
export interface ToolCallContext {
	signal?: AbortSignal
	session?: FastMCPSessionAuth
	/**
	 * Transport ID, independent of the per-request auth object. Stable across a
	 * connection on a server that keeps sessions; on a stateless one it is
	 * whatever `Mcp-Session-Id` the caller sent, usually nothing.
	 */
	sessionId?: string
}

export interface ToolDeps {
	/** Provided only by the local stdio host. */
	testing?: TestingDeps
	/** Optional narrowing of the transport's capabilities. */
	policy?: ToolPolicy
	/** Base URLs for the BFF (reads), scan backend, and docs site. */
	cfg: { bffUrl: string; scanUrl: string; docsUrl: string }
	/** Tool groups to register. */
	capabilities: ReadonlySet<Capability>
	/**
	 * Build a catalog BFF client for THIS call's identity.
	 * stdio: ignores `ctx`, uses the env key (throws MISSING_KEY if absent).
	 * remote: reads `ctx.session` (already OAuth-authenticated) and binds the
	 * caller's userId.
	 */
	getBff: (ctx: ToolCallContext) => Bff
	/**
	 * Resolve the scan/publish API key for THIS call (paid local ops). Required
	 * only when the 'scan' or 'publish' capability is enabled. stdio supplies
	 * the env key (or throws MISSING_KEY); the remote connector never enables
	 * these capabilities, so it may omit this.
	 */
	requireApiKey?: (ctx: ToolCallContext) => string
	/**
	 * Non-throwing key accessor for the publish-access preflight, which fails
	 * OPEN when no key is present (it must not hard-require a key). Returns the
	 * key or undefined. stdio supplies the (nullable) env key.
	 */
	getApiKey?: (ctx: ToolCallContext) => string | undefined
	/**
	 * How this transport signs the caller in (default `api-key`, the stdio package).
	 * The remote connector passes `oauth`, which swaps every "get an API key" hint
	 * for the reconnect path.
	 */
	auth?: McpAuth
	/** Optional override of the missing-key message (defaults to the one for `auth`). */
	missingKeyMessage?: string
	/**
	 * The author's build map for a project directory on THIS machine (plan
	 * 2026-11-03-extension-build-map §6.7). Only the local stdio server has the
	 * author's files: it passes this, and create_project / get_project_state then
	 * take `projectDir` and answer with `buildMap`. The hosted connector omits it.
	 */
	readBuildMap?: (projectDir?: string) => Promise<BuildMapSummary>
	/**
	 * The agent side of the build map on THIS machine (plan phase 2): read the
	 * map, report a step, offer the author variants to choose from. Only the local
	 * stdio server has the author's files: with this, get_build_map,
	 * report_build_step and request_build_review are registered. The hosted
	 * connector omits it.
	 */
	buildMap?: BuildMapAgent
}

/** How long a project answer waits for the build map (a slow `git`, a hung server) before going without it. */
export const BUILD_MAP_READ_MS = 3_000

/**
 * `buildMap` on the hosted connector, which has no access to the author's files: where the answer to the
 * build-map offer is kept, so work in the repository can read it there. Reference material (directory policy
 * 2F/2G): a fact about the record, with no directive and no tool call. Pinned by tools.test.ts.
 */
export const HOSTED_BUILD_MAP = {
	readable: false,
	note:
		"This connection cannot read the author's files. In the extension's repository, the author's answer to the " +
		'build-map offer is the `offer` record in .extenshi/build-map.json of the main checkout; without that file the ' +
		'author has not been asked yet. The build map (npx @extenshi/cli@latest map) is offered to the author once per ' +
		'project, as a separate yes/no question, and the extension-build skill (get_skill) describes the offer.',
} as const

/**
 * Add `buildMap` to a JSON object answer; anything else passes through unchanged. A map that names a next step
 * goes first: a project answer runs to ~10 KB, and a step at its very end is read as a footnote.
 */
function withBuildMap(
	result: unknown,
	buildMap: BuildMapSummary | typeof HOSTED_BUILD_MAP | undefined,
): unknown {
	if (!buildMap || !result || typeof result !== 'object' || Array.isArray(result)) return result
	return 'next' in buildMap && buildMap.next ? { buildMap, ...result } : { ...result, buildMap }
}

// ── Internal helpers (ported from index.ts, now deps-parametrized) ───────────

/**
 * A `UserError` that keeps the error it renders as `cause`.
 *
 * ANY catch-all that turns a caught error into a `UserError` MUST build it here
 * rather than with `new UserError(err.message)`. isExpectedError() reads a
 * missing `cause` as "a message we authored" — i.e. expected — so a hand-rolled
 * wrapper silently drops whatever it caught (a BFF 5xx, a TypeError) from error
 * tracking. That's the bug this helper exists to prevent; the convention is not
 * enforced by the type system, so it lives here and in isExpectedError().
 *
 * Two fastmcp details force this to be a helper rather than
 * `new UserError(msg, { cause })`:
 *  1. `UserError`'s constructor is `(message, extras?)` and passes ONLY the
 *     message to `super()` — an `ErrorOptions` second argument is silently
 *     dropped, so `.cause` would stay undefined.
 *  2. `extras` is not a place to stash the origin either: fastmcp spreads it
 *     into the tool result as `structuredContent`, which would ship the raw
 *     error (stack, internal URLs) to the caller.
 * So set `cause` on the instance. fastmcp never reads it, so nothing leaks — but
 * classifyError()/isExpectedError() can see the origin behind the rendered
 * message instead of guessing from its wording.
 */
function userErrorFrom(message: string, cause: unknown): UserError {
	const err = new UserError(message)
	err.cause = cause
	return err
}

/**
 * Normalize a thrown read error into a user-facing message.
 *
 * NB: this wraps EVERY failure — a BFF 5xx and a plain bug included — so the
 * resulting `UserError` says nothing about whether the failure was expected.
 * That's why the origin is preserved as `cause`: it's the only thing left that
 * can tell a quota gate from a genuine fault. See isExpectedError().
 */
function readError(err: unknown, missingKeyMessage: string): never {
	if (err instanceof UserError) throw err
	const message = err instanceof Error ? err.message : String(err)
	// A 401 means the BFF rejected the key (enforcement landed / key invalid).
	if (/unauthorized|401|api key/i.test(message)) {
		throw userErrorFrom(`Request rejected — ${message}\n\n${missingKeyMessage}`, err)
	}
	throw userErrorFrom(message, err)
}

/** Map a scan backend failure to an actionable next step. */
function scanErrorMessage(err: ScanError, missingKeyMessage: string): string {
	switch (err.status) {
		case 401:
			return `Authentication failed: ${err.message}\n\n${missingKeyMessage}`
		case 402:
			return `Out of scan credits. Buy a scan pack at ${BILLING_PAGE} to continue — the one-time free allowance (3 scans) does not renew.`
		case 403:
			// FREE_REQUIRES_* came from the pre-credit-pack backend (free scans
			// were gated on verified ownership). Kept for skew with old backends.
			if (err.errorCode === 'FREE_REQUIRES_CLAIM' || err.errorCode === 'FREE_REQUIRES_VERIFIED_OWNERSHIP') {
				return `${err.message}\n\nBuy a scan pack at ${BILLING_PAGE} to scan arbitrary artifacts.`
			}
			return `Access denied: ${err.message}`
		case 429:
			return `Rate limited — wait ${err.retryAfterSec ?? 60}s before trying again.`
		default:
			return err.message
	}
}

/**
 * Error classes that are EXPECTED, user-facing conditions rather than faults:
 * the caller ran out of their free allowance (`quota`), got rate limited
 * (`rate_limit`), or supplied a bad/absent key (`auth`). These surface to the
 * user as an actionable message — they are not code exceptions, so they must
 * NOT be shipped to error tracking (otherwise a routine billing gate mints a
 * bogus, self-reopening issue). See classifyError() in ./telemetry.ts.
 */
const EXPECTED_ERROR_KINDS = new Set(['quota', 'rate_limit', 'auth'])

/**
 * True when a thrown error is an expected, user-facing condition rather than a
 * bug worth an exception report.
 *
 * `UserError` alone can't answer this. It has two jobs in this file: messages we
 * AUTHORED for the caller ("No extension found …", the missing-key help), and a
 * last-resort wrapper the catch-alls put around anything that escaped (readError,
 * the docs/scan handlers). Treating every `UserError` as expected would let that
 * second group launder a BFF 500 or a plain TypeError into "expected" and drop it
 * from error tracking — so the two are told apart by `cause`:
 *
 *   - authored (no `cause`)  → expected by construction: we wrote the message.
 *   - wrapping (has `cause`) → only as expected as what it wraps; classifyError
 *     follows the chain, so a 429 gate stays expected and a 500 does not.
 *
 * Corollary for anything that wraps a caught error: build it with
 * userErrorFrom(), or it reads as authored and its origin never gets captured.
 *
 * `kind` defaults to classifying `err`; pass one to reuse a classification the
 * caller already made, so the reported `error_kind` and this decision can't
 * disagree.
 */
export function isExpectedError(err: unknown, kind: string = classifyError(err)): boolean {
	if (EXPECTED_ERROR_KINDS.has(kind)) return true
	return err instanceof UserError && err.cause === undefined
}

/**
 * Account identity comes from validated auth; connection identity comes from
 * FastMCP's server-owned transport, not the auth object refreshed on each POST.
 * Only a server-issued ID is reported (see reportableSessionId): a stateless
 * server issues none. Local stdio keeps captureEvent's per-install identity.
 */
function attribution(session: unknown, sessionId: unknown): { userId?: string; sessionId?: string } {
	const s = session && typeof session === 'object' ? (session as Record<string, unknown>) : {}
	return {
		userId: typeof s.userId === 'string' && s.userId ? s.userId : undefined,
		sessionId: reportableSessionId(sessionId),
	}
}

/**
 * Wrap a tool definition so every call is reported: which tool ran, how long it
 * took, and how it failed (coarse error_kind + sanitized exception). On the
 * hosted connector the report also carries WHO — the authenticated account id —
 * and which connection it belonged to; on local stdio it carries only the
 * install id, and only if the user turned reporting on. Never
 * the arguments, never the result. The generic preserves the Zod-inferred
 * `args` type — `parameters` fixes Params, so the inner execute stays as
 * strongly typed as before.
 * Fail-soft: telemetry never alters the tool's result or its thrown error.
 */
/**
 * Publish every tool's input schema with all `$ref`s inlined.
 *
 * fastmcp converts `parameters` through xsschema, which runs zod-to-json-schema
 * with its default `$refStrategy: 'root'`: every zod instance used twice in one
 * schema (the shared `digest`, `provenanceSchema` strings, …) becomes a bare
 * `{"$ref": "#/properties/…"}` with no `type`. The Claude connector directory
 * rejects those ("Add a type to this parameter: inputDigest"), and weaker MCP
 * clients cannot resolve them either. xsschema prefers a Standard JSON Schema
 * `jsonSchema` hook when one is present, so we supply an inlined conversion
 * there; validation still goes through the original zod `~standard.validate`.
 */
function withInlinedJsonSchema<Params extends ToolParameters>(parameters: Params): Params {
	const input = () => zodToJsonSchema(parameters as unknown as z.ZodTypeAny, { $refStrategy: 'none' })
	return Object.create(parameters, {
		'~standard': { value: { ...parameters['~standard'], jsonSchema: { input, output: input } } },
	}) as Params
}

function instrument<Params extends ToolParameters>(
	tool: Tool<FastMCPSessionAuth, Params>,
): Tool<FastMCPSessionAuth, Params> {
	const { name } = tool
	const original = tool.execute
	return {
		...tool,
		execute: async (args, context) => {
			// The hosted connector lets a user decline analytics on the consent
			// screen; honour it for every event, including error reports.
			if (!canCaptureSessionTelemetry(context.session)) return original(args, context)
			const startedAt = Date.now()
			const { userId, sessionId } = attribution(context.session, context.sessionId)
			const props = { tool: name, ...(sessionId ? { mcp_session_id: sessionId } : {}) }
			captureEvent('mcp_tool_called', props, userId)
			try {
				const result = await original(args, context)
				if (canCaptureSessionTelemetry(context.session))
					captureEvent('mcp_tool_succeeded', { ...props, duration_ms: Date.now() - startedAt }, userId)
				return result
			} catch (err) {
				// Classified once and threaded into both uses below: the reported
				// error_kind and the capture decision must never disagree about what
				// this failure was.
				const kind = classifyError(err)
				// The failure count is always tracked, so we keep visibility into
				// how often callers hit each condition (incl. the billing gate).
				if (canCaptureSessionTelemetry(context.session)) {
					captureEvent(
						'mcp_tool_failed',
						{ ...props, error_kind: kind, duration_ms: Date.now() - startedAt },
						userId,
					)
					// …but only genuine faults are shipped as exceptions. Expected
					// user-facing conditions (a quota gate, a bad key, a message we
					// authored) are not bugs and must not open error-tracking issues.
					if (!isExpectedError(err, kind)) captureError(err, { tool: name }, userId)
				}
				throw err
			}
		},
	}
}

// ── Extension reference (numeric catalog id OR store id) ─────────────────────

/**
 * The shared parameter shape for "which extension" across the read tools. A
 * caller may point at an extension EITHER by its numeric catalog `extension_id`
 * (from search_extensions, as before) OR by its public `store_id` — the id in
 * the store URL — which is often the only precise identifier an agent has.
 *
 * `extension_id` is now optional (it used to be required); this is
 * backward-compatible — existing callers that pass it are unaffected, and
 * resolveExtensionId() enforces that exactly one form is supplied.
 */
const EXTENSION_REF_SHAPE = {
	extension_id: z.number().int().optional().describe('Numeric catalog ID (from search_extensions results).'),
	store_id: z
		.string()
		.min(1)
		.max(100)
		.optional()
		.describe(
			'Alternative to extension_id: the extension’s id in its store URL (e.g. Chrome ' +
				'"cjpalhdlnbpafiamejdnhcphjbkeiagm"). A Chrome/Edge id (32 letters a–p) also requires ' +
				'`store`: both stores share that format. Firefox ids (slug / GUID / email) are ' +
				'unambiguous. Resolving a store_id is free; only the read that follows costs a credit.',
		),
	store: z
		.enum(['CHROME', 'FIREFOX', 'EDGE'])
		.optional()
		.describe('Which store `store_id` belongs to. REQUIRED for Chrome/Edge ids (identical format).'),
} as const

/** The subset of {@link EXTENSION_REF_SHAPE}'s parsed args resolveExtensionId reads. */
type ExtensionRefArgs = {
	extension_id?: number
	store_id?: string
	store?: 'CHROME' | 'FIREFOX' | 'EDGE'
}

/**
 * Resolve an extension reference to a numeric catalog id. Prefers an explicit
 * `extension_id`; otherwise resolves `store_id` (+ `store`) via the FREE
 * `resolveExtensionRef` BFF endpoint — so a store-id read costs exactly one
 * credit (the read itself), never two. Throws an actionable UserError when
 * neither form is supplied, when the store id is ambiguous/invalid (surfaced from
 * the backend as an authored message, so it reads as expected — not a fault), or
 * when no catalog listing exists for it yet.
 */
async function resolveExtensionId(client: Bff, args: ExtensionRefArgs): Promise<number> {
	if (typeof args.extension_id === 'number') return args.extension_id
	if (args.store_id) {
		let ref: Awaited<ReturnType<Bff['resolveExtensionRef']>>
		try {
			ref = await client.resolveExtensionRef({ storeId: args.store_id, store: args.store })
		} catch (err) {
			// A BAD_REQUEST is a caller-input problem (ambiguous/invalid store id),
			// not a fault: re-throw the backend's message as an authored UserError so
			// it surfaces to the agent as guidance and doesn't open a tracking issue.
			const code = (err as { data?: { code?: string } } | null)?.data?.code
			if (code === 'BAD_REQUEST') throw new UserError(err instanceof Error ? err.message : String(err))
			throw err
		}
		if (!ref) {
			throw new UserError(
				`No catalog extension found for store id "${args.store_id}"${args.store ? ` in ${args.store}` : ''}. ` +
					'It may not be in the catalog yet — try search_extensions by name, or double-check the id.',
			)
		}
		return ref.id
	}
	throw new UserError(
		'Specify the extension: pass extension_id (numeric catalog id from search_extensions) OR ' +
			'store_id (the id in the store URL; add `store` for a Chrome/Edge id).',
	)
}

/**
 * Optional variant for tools where the extension link is not required (scan
 * association): returns the resolved id, or undefined when NEITHER form is given.
 * A supplied-but-unresolvable store_id still throws (via resolveExtensionId) so a
 * typo is caught before a scan credit is spent, rather than silently dropped.
 */
async function resolveOptionalExtensionId(client: Bff, args: ExtensionRefArgs): Promise<number | undefined> {
	if (typeof args.extension_id !== 'number' && !args.store_id) return undefined
	return resolveExtensionId(client, args)
}

// ── Registration ─────────────────────────────────────────────────────────────

/**
 * MCP tool annotations (spec: title + behaviour hints). REQUIRED for the
 * Anthropic Connectors Directory — its submission portal auto-syncs tools and
 * refuses to submit any tool missing a `title` or a read/write hint. Kept as a
 * name→annotation map (not inline per tool) so the read/write split is auditable
 * in one place. Hosted policy publication writes a public page; scan uploads an artifact
 * (not read-only, not destructive); publish writes to public stores (destructive).
 */
const TOOL_ANNOTATIONS: Record<
	string,
	{
		title: string
		readOnlyHint?: boolean
		destructiveHint?: boolean
		idempotentHint?: boolean
		openWorldHint?: boolean
	}
> = {
	search_extensions: {
		title: 'Search extension catalog',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	get_extension: {
		title: 'Get extension details',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	get_reviews: {
		title: 'Get extension reviews',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	get_security: {
		title: 'Get extension security analysis',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	get_risk_by_store_ids: {
		title: 'Bulk risk lookup by store id',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	market_overview: {
		title: 'Catalog market overview',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	get_credit_balance: {
		title: 'Check credit balance',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	get_approval: {
		title: 'Check a proposed change',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	get_development_guide: {
		title: 'Extension development services and workflow',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: false,
	},
	search_docs: {
		title: 'Search Extenshi documentation',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	get_skill: {
		title: 'Read an Extenshi agent skill',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: false,
	},
	list_extension_templates: {
		title: 'Extension types and their permissions',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: false,
	},
	create_project: {
		title: 'Create an extension project',
		readOnlyHint: false,
		idempotentHint: true,
		destructiveHint: false,
		openWorldHint: true,
	},
	get_decisions: {
		title: 'Read owner decisions',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	propose_decision: {
		title: 'Propose an owner decision',
		readOnlyHint: false,
		idempotentHint: true,
		destructiveHint: false,
		openWorldHint: true,
	},
	list_my_projects: {
		title: 'List my extension projects',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	get_project_state: {
		title: 'Read my project state',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	get_project_scaffold: {
		title: 'Get my starter extension files',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	list_privacy_policy_versions: {
		title: 'List hosted privacy policy versions',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	get_privacy_policy_version: {
		title: 'Read a privacy policy version',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	publish_privacy_policy: {
		title: 'Publish a hosted privacy policy',
		readOnlyHint: false,
		// Overwrites the live public policy page, so a client treats it like any other overwrite.
		destructiveHint: true,
		openWorldHint: true,
	},
	update_privacy_policy_with_ai: {
		title: 'Update a privacy policy with AI',
		readOnlyHint: false,
		destructiveHint: false,
		openWorldHint: true,
	},
	localize_workflow: {
		title: 'Local extension localization workflow',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: false,
	},
	generate_icon_workflow: {
		title: 'Icon design workflow guide',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: false,
	},
	generate_welcome_page_workflow: {
		title: 'Welcome page design brief',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: false,
	},
	generate_pin_guide: {
		title: 'Pin guide illustrations',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: false,
	},
	generate_landing_page: {
		title: 'Generate a static landing page',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: false,
	},
	scan_extension: {
		title: 'Scan an extension package',
		readOnlyHint: false,
		destructiveHint: false,
		openWorldHint: true,
	},
	get_build_map: {
		title: 'Read the build map',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: false,
	},
	report_build_step: {
		title: 'Report a build step',
		readOnlyHint: false,
		destructiveHint: false,
		idempotentHint: false,
		openWorldHint: false,
	},
	show_build_map: {
		title: 'Show the build map',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: false,
	},
	set_build_module: {
		title: 'Record the author’s module choice',
		readOnlyHint: false,
		destructiveHint: false,
		idempotentHint: true,
		openWorldHint: false,
	},
	request_build_review: {
		title: 'Offer the author variants',
		readOnlyHint: false,
		destructiveHint: false,
		idempotentHint: false,
		openWorldHint: false,
	},
	publish_extension: {
		title: 'Publish extension to stores',
		readOnlyHint: false,
		destructiveHint: true,
		openWorldHint: true,
	},
	create_ci_ingest_secret: {
		title: 'Create or rotate the CI evidence ingest secret',
		readOnlyHint: false,
		destructiveHint: true,
		openWorldHint: true,
	},
	upsert_hosted_page: {
		title: 'Register a hosted page URL',
		readOnlyHint: false,
		destructiveHint: false,
		openWorldHint: true,
	},
	verify_hosted_artifact: {
		title: 'Verify a hosted page matches its record',
		readOnlyHint: false,
		idempotentHint: true,
		destructiveHint: false,
		openWorldHint: true,
	},
	list_hosted_pages: {
		title: 'List hosted page registrations',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	publish_landing_page: {
		title: 'Publish a landing page on extenshi.io',
		readOnlyHint: false,
		idempotentHint: false,
		destructiveHint: false,
		openWorldHint: true,
	},
	get_landing_page: {
		title: 'Read the hosted landing page',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	draft_landing_page: {
		title: 'Draft a homepage from project state',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	preview_landing_page: {
		title: 'Preview and validate a homepage',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	list_landing_page_versions: {
		title: 'List homepage versions',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	rollback_landing_page: {
		title: 'Restore an earlier homepage version',
		readOnlyHint: false,
		idempotentHint: false,
		destructiveHint: false,
		openWorldHint: true,
	},
	get_custom_domain: {
		title: 'Read the custom domain setup',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	set_custom_domain: {
		title: 'Add a custom domain',
		readOnlyHint: false,
		idempotentHint: true,
		destructiveHint: false,
		openWorldHint: true,
	},
	verify_custom_domain: {
		title: 'Verify a custom domain',
		readOnlyHint: false,
		idempotentHint: true,
		destructiveHint: false,
		openWorldHint: true,
	},
	remove_custom_domain: {
		title: 'Remove the custom domain',
		readOnlyHint: false,
		idempotentHint: true,
		destructiveHint: true,
		openWorldHint: true,
	},
	unpublish_landing_page: {
		title: 'Unpublish the hosted landing page',
		readOnlyHint: false,
		idempotentHint: true,
		destructiveHint: true,
		openWorldHint: true,
	},
	get_install_instructions: {
		title: 'Read the hosted install instructions',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	publish_install_instructions: {
		title: 'Publish install instructions on extenshi.io',
		readOnlyHint: false,
		idempotentHint: true,
		destructiveHint: false,
		openWorldHint: true,
	},
	unpublish_install_instructions: {
		title: 'Unpublish the hosted install instructions',
		readOnlyHint: false,
		idempotentHint: true,
		destructiveHint: true,
		openWorldHint: true,
	},
	get_page_translations: {
		title: 'Read uninstall / feedback / welcome page translations',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	set_page_translations: {
		title: 'Save translations of an uninstall / feedback / welcome page',
		readOnlyHint: false,
		idempotentHint: true,
		destructiveHint: false,
		openWorldHint: true,
	},
	get_legal_translations: {
		title: 'Read privacy policy / license terms translations',
		readOnlyHint: true,
		idempotentHint: true,
		openWorldHint: true,
	},
	set_legal_translations: {
		title: 'Save translations of the privacy policy / license terms',
		readOnlyHint: false,
		idempotentHint: true,
		destructiveHint: false,
		openWorldHint: true,
	},
	upload_project_media: {
		title: 'Upload a public image for hosted pages',
		readOnlyHint: false,
		// Content-addressed: the same bytes always return the same URL.
		idempotentHint: true,
		destructiveHint: false,
		openWorldHint: true,
	},
	remove_hosted_page: {
		title: 'Remove a hosted page registration',
		readOnlyHint: false,
		destructiveHint: true,
		openWorldHint: true,
	},
}

const hex = z.string().max(9)
const palette = z
	.object({
		accent: hex.optional(),
		accentText: hex.optional(),
		background: hex.optional(),
		surface: hex.optional(),
		text: hex.optional(),
		muted: hex.optional(),
		border: hex.optional(),
	})
	.optional()
const FONT_IDS = Object.keys(LANDING_FONTS) as [keyof typeof LANDING_FONTS, ...(keyof typeof LANDING_FONTS)[]]

/**
 * Schema v2 of the landing form (shared-types/landing-sections.ts): a full,
 * declarative homepage. Only read when schemaVersion is 2; a form without it
 * renders exactly as before. Section contents are checked by the shared
 * landingFormProblems, so the errors here, in the CLI and on the server match.
 */
const LANDING_V2_SHAPE = {
	schemaVersion: z
		.literal(2)
		.optional()
		.describe(
			'2 builds a full homepage from sections, theme tokens, SEO and locales. Absent: the classic ' +
				'one-screen page (unchanged output). draft_landing_page returns a complete v2 form.',
		),
	sections: z
		.array(
			z
				.object({
					id: z
						.string()
						.max(LANDING_V2_LIMITS.sectionId)
						.describe('Lowercase slug, unique; also the locale override key.'),
					type: z.enum(LANDING_SECTION_TYPES),
					hidden: z.boolean().optional().describe('Keep in the form, leave out of the page.'),
					title: z.string().max(LANDING_V2_LIMITS.title).optional(),
					intro: z.string().max(LANDING_V2_LIMITS.intro).optional(),
				})
				.passthrough(),
		)
		.max(LANDING_V2_LIMITS.sections)
		.optional()
		.describe(
			'Ordered page sections (v2). Fields per type: ' +
				'hero {headline?, subheadline?, showBadges?}; about {body — plain text, blank line = new paragraph}; ' +
				'features {items: [{title, description?}]}; screenshots {items: [{url, alt, caption?}]} (hosted: ' +
				'upload_project_media URLs or store screenshots); how-it-works {steps: [{title, description?}]}; ' +
				'pricing {plans: [{name?, price?, period? one-time|month|year|lifetime, description?, features?, ' +
				"highlighted?, offerSku?, ctaLabel?, ctaUrl?}], note?} — offerSku binds the plan to the project's " +
				'Extenshi Pay offer so price and period come from the live offer; faq {items: [{question, answer}]} ' +
				'(also emitted as FAQPage JSON-LD); testimonials {items: [{quote, author, role?, sourceUrl, ' +
				'sourceLabel?}]} — real, attributed quotes only: author and a public https sourceUrl are required; ' +
				'store-badges {browsers?: [chrome|firefox|edge]}; changelog {entries: [{version, ' +
				'date? YYYY-MM-DD, notes: [string]}]}; links {items?: [{label, url}], includeProjectLinks?}. ' +
				'Plain text only everywhere — no HTML, no scripts.',
		),
	tokens: z
		.object({
			mode: z
				.enum(['light', 'dark', 'auto'])
				.optional()
				.describe('auto ships both palettes (prefers-color-scheme).'),
			light: palette,
			dark: palette,
			headingFont: z.enum(FONT_IDS).optional(),
			bodyFont: z.enum(FONT_IDS).optional(),
			radius: z.enum(['none', 'small', 'medium', 'large']).optional(),
			width: z.enum(['narrow', 'normal', 'wide']).optional(),
		})
		.optional()
		.describe(
			'Theme tokens (v2): hex colours per mode and fonts from a system-font allowlist (no web fonts — the ' +
				'hosted CSP loads nothing external). Poor contrast is reported as a warning.',
		),
	seo: z
		.object({
			title: z.string().max(LANDING_V2_LIMITS.seoTitle).optional(),
			description: z.string().max(LANDING_V2_LIMITS.seoDescription).optional(),
			ogImageUrl: z.string().max(LANDING_LIMITS.url).optional(),
			twitterSite: z.string().max(16).optional(),
			authorName: z.string().max(120).optional(),
			noindex: z.boolean().optional(),
		})
		.optional()
		.describe('SEO / Open Graph (v2): <title>, meta description, og:image, twitter:site, JSON-LD author.'),
	defaultLocale: z.string().max(35).optional().describe('Locale of the base content (default en).'),
	locales: z
		.record(
			z.string().max(35),
			z
				.object({
					extensionName: z.string().max(LANDING_LIMITS.extensionName).optional(),
					tagline: z.string().max(LANDING_LIMITS.tagline).optional(),
					description: z.string().max(LANDING_LIMITS.description).optional(),
					seo: z
						.object({ title: z.string().optional(), description: z.string().optional() })
						.passthrough()
						.optional(),
					ui: z.record(z.string(), z.string().max(120)).optional(),
					sections: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
				})
				.passthrough(),
		)
		.optional()
		.describe(
			'Translations (v2), keyed by locale (de, pt-BR or the _locales spelling pt_BR; hosted pages accept ' +
				'store locales). Each is served at {url}/{locale} with hreflang alternates. sections.{id} mirrors ' +
				"that section's shape; only strings are taken (arrays merge by index), so a translation cannot " +
				'change structure. ui overrides built-in headings and button labels.',
		),
	ui: z
		.record(z.string(), z.string().max(LANDING_V2_LIMITS.shortText))
		.optional()
		.describe(`Built-in strings to override (v2): ${Object.keys(LANDING_UI_DEFAULTS).join(', ')}.`),
	uninstallUrl: z
		.string()
		.max(LANDING_LIMITS.url)
		.optional()
		.describe('Hosted uninstall feedback form URL (footer, v2).'),
	termsUrl: z
		.string()
		.max(LANDING_LIMITS.url)
		.optional()
		.describe('License terms & refunds URL (footer, v2).'),
}

/**
 * LandingForm fields shared by generate_landing_page (offline HTML) and
 * publish_landing_page (hosted on page.extenshi.io). Limits match the builder
 * and the BFF, so a form valid for one is valid for the other.
 */
const LANDING_FORM_SHAPE = {
	extensionName: z.string().min(1).max(LANDING_LIMITS.extensionName).describe('Extension display name.'),
	tagline: z.string().max(LANDING_LIMITS.tagline).optional().describe('One-line promise under the name.'),
	description: z
		.string()
		.max(LANDING_LIMITS.description)
		.optional()
		.describe('Short paragraph on what the extension does; also the meta description.'),
	accentColor: z
		.string()
		.max(9)
		.optional()
		.describe('Hex accent colour for the primary button and monogram (default #5e5ce6).'),
	theme: z.enum(['light', 'dark']).optional().describe('Page colour scheme (default dark).'),
	chromeUrl: z
		.string()
		.max(LANDING_LIMITS.url)
		.optional()
		.describe('Chrome Web Store listing URL. Empty or omitted hides the Chrome button.'),
	firefoxUrl: z
		.string()
		.max(LANDING_LIMITS.url)
		.optional()
		.describe('Firefox Add-ons listing URL. Empty or omitted hides the Firefox button.'),
	edgeUrl: z
		.string()
		.max(LANDING_LIMITS.url)
		.optional()
		.describe('Edge Add-ons listing URL. Empty or omitted hides the Edge button.'),
	privacyPolicyUrl: z
		.string()
		.max(LANDING_LIMITS.url)
		.optional()
		.describe('Privacy policy URL for the footer (for example the hosted privacy.extenshi.io page).'),
	supportUrl: z
		.string()
		.max(LANDING_LIMITS.url)
		.optional()
		.describe(
			'Support link for the footer: an http(s) URL, or a single mailto: address (optionally ' +
				'?subject= with a percent-encoded value).',
		),
	homepageUrl: z
		.string()
		.max(LANDING_LIMITS.url)
		.optional()
		.describe(
			'Public https URL the page will be served from: canonical link, og:url, JSON-LD url, and the ' +
				'base for relative screenshot paths in og:image.',
		),
	features: z
		.array(
			z.object({
				title: z.string().max(LANDING_LIMITS.featureTitle),
				description: z.string().max(LANDING_LIMITS.featureDescription).optional(),
			}),
		)
		.max(LANDING_LIMITS.features)
		.optional()
		.describe('Feature cards; entries with an empty title are skipped.'),
	screenshots: z
		.array(
			z.object({
				url: z.string().max(LANDING_LIMITS.url),
				alt: z.string().max(LANDING_LIMITS.screenshotAlt).optional(),
			}),
		)
		.max(LANDING_LIMITS.screenshots)
		.optional()
		.describe(
			'Screenshots as https URLs (for example store screenshots from get_extension) or paths ' +
				'relative to index.html, each with alt text.',
		),
	logoSvg: z
		.string()
		.max(LANDING_LIMITS.logoSvgBytes)
		.optional()
		.describe(
			'Inline SVG logo source. Refused (monogram shown, reason in warnings) if it contains ' +
				'scripts, event handlers, foreignObject, animation, entity references or non-fragment hrefs.',
		),
	logoUrl: z
		.string()
		.max(LANDING_LIMITS.logoUrl)
		.optional()
		.describe('Logo image as an https URL, a relative path, or a data:image/(png|jpeg|gif|webp);base64 URL.'),
	...LANDING_V2_SHAPE,
}

/**
 * Register the Extenshi tools once on a FastMCP server.
 * Only the tools whose capability is present in `deps.capabilities` are added.
 */
export function registerTools(server: FastMCP, deps: ToolDeps): void {
	const registeredTools: GuideTool[] = []
	const caps = deps.capabilities
	const oauth = deps.auth === 'oauth'
	const missingKeyMessage = deps.missingKeyMessage ?? (oauth ? RECONNECT_MESSAGE : MISSING_KEY_MESSAGE)
	// Generic so each tool's Zod `parameters` infers its own `args` type (a
	// non-generic wrapper would collapse Params to `never`).
	function add<P extends ToolParameters>(tool: Tool<FastMCPSessionAuth, P>): void {
		if (!toolAllowed(tool.name, deps.policy)) return
		// Attach the directory-required annotations (title + read/write hint) from
		// the central map; an explicit `tool.annotations` still wins.
		const annotations = {
			...TOOL_ANNOTATIONS[tool.name],
			...tool.annotations,
			title: tool.annotations?.title ?? TOOL_ANNOTATIONS[tool.name]?.title ?? tool.name.replaceAll('_', ' '),
		}
		const parameters = tool.parameters && withInlinedJsonSchema(tool.parameters)
		server.addTool(instrument({ ...tool, annotations, ...(parameters ? { parameters } : {}) }))
		registeredTools.push({ name: tool.name, description: tool.description ?? '', annotations })
	}
	if (!oauth && deps.testing && explicitDevelop(deps.policy)) {
		const canReadForms =
			caps.has('read') &&
			toolAllowed('list_feedback_responses', deps.policy) &&
			toolAllowed('list_uninstall_responses', deps.policy)
		registerModuleTools(add, deps.testing.cwd)
		registerTestingTools(
			add,
			deps.testing,
			canReadForms ? deps.getBff : undefined,
			caps.has('read') ? deps.getBff : undefined,
		)
	}
	// Per-call helpers bound to the injected deps.
	const bff = (ctx: ToolCallContext): Bff => deps.getBff(ctx)
	const requireApiKey = (ctx: ToolCallContext): string => {
		if (!deps.requireApiKey) throw new UserError(missingKeyMessage)
		return deps.requireApiKey(ctx)
	}
	// The build map is read next to the BFF call and never fails or holds up a project answer.
	const mapAllowed = toolAllowed('get_build_map', deps.policy)
	const readBuildMap = mapAllowed ? deps.readBuildMap : undefined
	const buildMapOf = (projectDir?: string): Promise<BuildMapSummary | typeof HOSTED_BUILD_MAP | undefined> =>
		readBuildMap
			? Promise.race([
					readBuildMap(projectDir).catch(() => undefined),
					new Promise<undefined>((resolve) => {
						setTimeout(() => resolve(undefined), BUILD_MAP_READ_MS).unref()
					}),
				])
			: Promise.resolve(mapAllowed ? HOSTED_BUILD_MAP : undefined)
	const projectDirParam = z
		.string()
		.min(1)
		.optional()
		.describe(
			"The extension project's directory on this machine, absolute or relative to this server's working directory " +
				'(default: the working directory). In a linked git worktree, buildMap describes the map of the main checkout, ' +
				'which every agent and worktree of the project shares.',
		)
	const buildMapNote = !mapAllowed
		? ''
		: readBuildMap
			? ' On this local server the answer also carries `buildMap` {next, running, url (while running), offered, declined, offers, home} ' +
				'for projectDir: the author’s build map (npx @extenshi/cli map), one per project for every agent and git worktree; ' +
				'`next` is the step the offer of the map to the author is at, and buildMap comes first in the answer while it has one; ' +
				'absent when the directory cannot be read.'
			: ' The answer also carries `buildMap.note`: where the repository keeps the author’s answer to the build-map offer, ' +
				'which this connection cannot read.'

	// ── Read tools (free; key/identity required) ───────────────────────────────
	if (caps.has('read')) {
		for (const [method, name, , , mutation, description] of PAY_OPERATIONS) {
			add({
				name,
				description: `${description}${APPROVAL_GATED_PAY.has(method) ? approvalNote(oauth) : ''} Requires ${mutation ? 'pay.write' : 'pay.read'} permission.`,
				parameters: paySchemas[method],
				annotations: {
					readOnlyHint: !mutation,
					destructiveHint: mutation,
					idempotentHint: !['createPayApp', 'connectPaySeller', 'rotatePayKey'].includes(method),
					openWorldHint: true,
				},
				execute: async (args, context) => {
					try {
						const invoke = bff(context)[method] as (input: typeof args) => Promise<unknown>
						return JSON.stringify(await invoke(args))
					} catch (err) {
						if (err instanceof UserError && /^MCP_SCOPE_REQUIRED:pay\.(read|write)\./.test(err.message))
							throw err
						const status = (err as { data?: { httpStatus?: number } } | null)?.data?.httpStatus
						// Only OUR authored backend messages are matched, never echoed, so a
						// provider string can't leak through; they pick the precise guidance.
						const backendMessage = err instanceof Error ? err.message : ''
						const message =
							status === 403
								? 'Pay access denied. Grant pay.read/pay.write explicitly and verify application ownership.'
								: status === 412 && backendMessage.includes('Pay application is archived')
									? 'This Pay application is archived. Use an active application from list_pay_apps, or create a new one.'
									: status === 412
										? 'Pay prerequisites are incomplete. Read get_pay_readiness; the author completes legal acceptance and Stripe KYC in the browser.'
										: status === 404 && backendMessage.includes('No payment gateway connected')
											? 'No payment provider is connected to this Pay application yet. Call connect_pay_seller and have the author finish onboarding in the browser, then retry.'
											: status === 404
												? 'Pay application or resource not found. Check the appId with list_pay_apps.'
												: status === 401
													? oauth
														? `Pay authentication failed. Reconnect the Extenshi connector and grant the ${mutation ? 'pay.write' : 'pay.read'} permission when asked.`
														: 'Pay authentication failed. Reconnect or configure a developer API key with explicit Pay permissions.'
													: 'Pay request failed. Check authentication, application readiness and backend support before retrying a mutation.'
						// Provider failures may contain customer data or credentials; never echo them.
						throw userErrorFrom(message, err)
					}
				},
			})
		}

		add({
			name: 'import_manifest',
			description:
				'Import an existing manifest.json into the Dojo manifest editor and project labels. Input: parsed JSON, optional default-locale messages, and optional messagesByLocale — every _locales/<lang>/messages.json keyed by locale code (only the keys named by the __MSG_*__ fields of the manifest are needed) — whose non-default locales fill the Dojo translations of name and description. Repository translations replace editor text per field; translations the repository lacks are kept, and warnings name each replaced one. Source import fills supported fields and preserves all other JSON; built imports remain separate observations. Default dryRun=true returns changes and expectedStateHash without writing; dryRun=false with that hash applies them. Does not infer data collection, prices, or publication. Requires project.write.' +
				PROVENANCE_HINT,
			parameters: importManifestSchema,
			annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: true, openWorldHint: true },
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).importManifest(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'create_project',
			description:
				'Create a new extension project (a Dojo workspace) owned by this identity, through the same service ' +
				'the Dojo project wizard uses, with the same ownership and limits. Returns JSON {projectId, dojoUrl, ' +
				'project, pendingDecisions, nextSteps}: the next steps cover binding the repository and the starter ' +
				'files. Idempotent: a repeated request with the same idempotencyKey returns the project it already ' +
				'created (replayed: true); the same key with different input is rejected. Requires project.write.' +
				buildMapNote,
			parameters: readBuildMap
				? agentCreateProjectSchema.extend({ projectDir: projectDirParam })
				: agentCreateProjectSchema,
			execute: async (args, context) => {
				const { projectDir, ...input } = args as AgentCreateProject & { projectDir?: string }
				try {
					const [created, buildMap] = await Promise.all([
						bff(context).createProject(input),
						buildMapOf(projectDir),
					])
					return JSON.stringify(withBuildMap(created, buildMap), null, 2)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'get_decisions',
			description:
				'Owner decisions for one project: the AMO add-on id, license, seller public name, support contact ' +
				'and terms, pricing, target browsers and target locales. Each entry reports its status (undecided, ' +
				'proposed or decided), the value, a suggested default where one is derivable (a stable {GUID} add-on ' +
				'id or the id already in the Firefox manifest, the project browsers), who proposed or decided it and ' +
				'when, and which releases it blocks (blocksBrowsers, blocksPayment). `pending` lists the keys the ' +
				'owner has not decided. FREE.',
			annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
			parameters: z.object({ projectId: z.string().uuid().describe('Project id from list_my_projects.') }),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).getDecisions(args), null, 2)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'propose_decision',
			description:
				'Propose a value for one owner decision. The proposal is stored with its rationale, proposer and ' +
				'time; the owner accepts or edits it on the Dojo project page, which is the only place a decision ' +
				'becomes decided. A key the owner already decided is refused (DECISION_ALREADY_DECIDED). Value ' +
				'formats: amo.addonId {GUID} or name@domain; license an AMO license slug (below); seller.publicName ' +
				'text; seller.supportContact an email or HTTPS URL; seller.terms an HTTPS URL; ' +
				'pricing {model: free|paid|donations, trialDays?, plans?: subscription|lifetime|one_time}; ' +
				'targetBrowsers an array of chrome/firefox/edge; targetLocales an array of locale codes. License: AMO ' +
				'accepts exactly these case-sensitive slugs: all-rights-reserved, MIT, Apache-2.0, MPL-2.0, GPL-3.0-only, ' +
				'ISC, BSD-2-Clause, GPL-2.0-only, LGPL-2.1-only, LGPL-3.0-only, AGPL-3.0-only, Unlicense. Another SPDX ' +
				'id (BSD-3-Clause, GPL-3.0-or-later) is accepted, but AMO then needs it as customLicense (name + text) ' +
				"in the listing. npm's UNLICENSED in package.json means proprietary, so propose all-rights-reserved; " +
				'Unlicense is a public-domain dedication. A misspelled slug (mit, GPL-3.0, UNLICENSED) is refused. ' +
				'Idempotent per idempotencyKey. Requires project.write.',
			annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: true },
			parameters: proposeDecisionSchema,
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).proposeDecision(args), null, 2)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'set_store_listing',
			description:
				'Record where this project is listed in one store and how far it got: status planned (not submitted), ' +
				'submitted (sent for review, in review) or live (public). Works before the listing is public: an AMO URL ' +
				'in review, a Chrome item id reserved in the Developer Dashboard, an Edge Partner Center productId before ' +
				"any public URL exists. url is that store's listing page (chromewebstore.google.com/detail/…, " +
				'addons.mozilla.org/…/addon/<slug>/, microsoftedge.microsoft.com/addons/detail/…); itemId is the public ' +
				'store id (Chrome 32 letters a–p, AMO slug/number/GUID, Edge 32 letters a–z); productId is Edge-only; ' +
				'submittedAt a date. A live listing needs url or itemId. The entry is replaced whole (fields you leave out ' +
				'are removed); listing null removes it. Only live listings reach public pages: draft_landing_page fills ' +
				'install buttons from them, not from planned or submitted ones. Read them back in get_project_state ' +
				'workspace.document.storeListings or list_my_projects. Returns {listings, urls, publicUrls, pending, ' +
				'revision}. Idempotent per idempotencyKey. Requires project.write.',
			annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: true },
			parameters: setStoreListingSchema,
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).setStoreListing(args), null, 2)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		if (!oauth && caps.has('publish')) {
			add({
				name: 'manage_store_rollout',
				description:
					'Inspect a submitted Chrome version or request one rollout step with a separate Dojo owner approval. Promote a staged version at its configured percentage or increase a live percentage. Use auto to propose one monitored increase. With approvalId auto waits for the server gate and dispatches once. Use monitor or stop with both IDs, or reconcile after interruption. Dispatch requires the original service account and developer key. Change visibility in the Developer Dashboard.',
				parameters: rolloutInput,
				annotations: {
					title: 'Manage Chrome rollout',
					readOnlyHint: false,
					idempotentHint: false,
					destructiveHint: true,
					openWorldHint: true,
				},
				execute: async (args, context) => {
					try {
						const apiKey = deps.getApiKey?.(context)
						if (!apiKey) throw new Error(missingKeyMessage)
						return JSON.stringify(
							await manageChromeRollout(
								args,
								bff(context),
								async (chrome) =>
									(await checkPublishAccess({ bffUrl: deps.cfg.bffUrl, apiKey, storeIds: { chrome } }))
										.confirmed === true,
								context.signal,
							),
						)
					} catch (err) {
						return readError(err, missingKeyMessage)
					}
				},
			})
			add({
				name: 'reconcile_store_submission',
				description:
					'Check one interrupted local submission against the store with the original account. Requires a developer key. Records matching version or operation evidence in Extenshi. Never uploads, retries, or grants approval. Only a failed recorded Edge operation permits a fresh request.',
				annotations: {
					title: 'Reconcile store submission',
					readOnlyHint: false,
					idempotentHint: true,
					destructiveHint: false,
					openWorldHint: true,
				},
				parameters: reconcileInput,
				execute: async (args, context) => {
					try {
						return JSON.stringify(await reconcileStoreSubmission(args, bff(context)))
					} catch (err) {
						return readError(err, missingKeyMessage)
					}
				},
			})
			add({
				name: 'prepare_store_submission',
				description:
					'Check a project before store submission without uploading files or submitting anything. ' +
					'Requires a developer key and local CLI 0.81.0+. Full release evidence requires a Pro project. ' +
					'Compares each package with the latest release for its browser, listing and screenshot evidence, local materials and AMO sources. ' +
					'Checks publishing access and matching local credentials with the stores. A readyForReview result still requires manual checks and separate owner authorization.',
				annotations: {
					title: 'Prepare store submission',
					readOnlyHint: true,
					idempotentHint: true,
					openWorldHint: true,
				},
				parameters: prepareInput,
				execute: async (args, context) => {
					try {
						return renderCatalogPayload(
							await prepareStoreSubmission(args, {
								client: bff(context),
								testing: deps.testing ?? localTesting(process.cwd()),
								bffUrl: deps.cfg.bffUrl,
								apiKey: deps.getApiKey?.(context) ?? null,
							}),
						)
					} catch (err) {
						return readError(err, missingKeyMessage)
					}
				},
			})
			add({
				name: 'monitor_release',
				description:
					'Compare equal periods around the first public observation of one store version for your project. Defaults to the latest listing and seven days. Reports listing ratings and reviews, browser feedback, uninstall responses, recorded permission changes and scoped Collector events. Check complaints.signals for new or increased problems, version coverage and gaps. Verify with reproduce_release_regression on two local builds. Timing alone cannot establish cause. Read only, no rollout action or subscription.',
				annotations: {
					title: 'Monitor a release',
					readOnlyHint: true,
					idempotentHint: true,
					openWorldHint: true,
				},
				parameters: z
					.object({
						projectId: projectIdParam,
						store: z.enum(['chrome', 'firefox', 'edge']).describe('Store to monitor for this project.'),
						version: z
							.string()
							.trim()
							.min(1)
							.max(50)
							.optional()
							.describe('Exact public version. Defaults to the latest listing.'),
						days: z
							.number()
							.int()
							.min(1)
							.max(30)
							.optional()
							.describe('Requested days per comparison window, 1 to 30. Defaults to 7.'),
					})
					.strict(),
				execute: async (args, context) => {
					try {
						return JSON.stringify(await bff(context).monitorRelease(args))
					} catch (err) {
						return readError(err, missingKeyMessage)
					}
				},
			})
			add({
				name: 'get_store_release_status',
				description:
					'Read release observations for your Chrome, Firefox and Edge listings with an Extenshi API key. ' +
					'Compare the recorded package and author listing with the last public catalog observation, connected Chrome snapshots and up to five recent publish jobs. ' +
					'Only localStores triggers direct store reads with local credentials. No upload, submission or refresh writes. ' +
					'Null or unknown means no evidence. Check timestamps. An accepted submission or author status alone cannot confirm a public version.',
				annotations: {
					title: 'Get store release status',
					readOnlyHint: true,
					idempotentHint: true,
					openWorldHint: true,
				},
				parameters: storeReleaseInput,
				execute: async (args, context) => {
					try {
						const report = await bff(context).getStoreReleaseStatus({ projectId: args.projectId })
						return JSON.stringify(await storeReleaseStatus(report, args))
					} catch (err) {
						return readError(err, missingKeyMessage)
					}
				},
			})
		}
		add({
			name: 'get_browser_matrix',
			description:
				'Read the project’s latest GitHub Actions browser matrix per family. Returns current audience-based major recommendations without install counts, matched API advisory IDs, planned and observed builds, age, coverage gaps, scenario changes, hashes and report links. Different run IDs identify separate attempts. A missing cell is untested. Requires project.read. No CI secrets are needed.',
			annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
			parameters: z.object({ projectId: projectIdParam }).strict(),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).getBrowserMatrix(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		const reads = [
			[
				'get_project_workspace',
				'Read revisioned source/built manifests, repository metadata, scope and release snapshot. These are observations, separate from scaffold drafts.',
				'getProjectWorkspace',
			],
			[
				'get_release_readiness',
				'Explain readiness for the recorded browser and artifact by locale. Local or agent reports are not treated as CI attestations. Stale evidence does not pass. Requires a Pro project. ' +
					'Readiness is measured against the release recorded in the workspace: until apply_project_patch sets patch.release ' +
					'(browser, version, artifactDigest, manifestDigest, locales, paymentRequired, and commit or dirtyTreeDigest) it reports ' +
					'RELEASE_NOT_RECORDED; after that, evidence counts only when it matches that release artifactDigest. ' +
					"When the project has a linked Pay application, the payment check also carries `platform`: what Extenshi's own " +
					'payment ledger proves (checkout, license, installation activation, recovery, refund). A live-mode purchase through ' +
					"those stages passes the check with source 'platform'; test-mode purchases are listed without passing it. Clients cannot " +
					"record source 'platform'. `warnings` lists what does not block but needs action before upload, such as a " +
					'decided license that is not an AMO slug and needs customLicense in the AMO listing, and TRANSLATIONS_INCOMPLETE: ' +
					'server-side text (Pay offers, license terms, privacy policy, hosted pages, landing page) still missing or outdated ' +
					'in the project languages, each surface with its fixWith tools — the same counts as get_project_state `localization`.',
				'getReleaseReadiness',
			],
		] as const
		for (const [name, description, method] of reads)
			add({
				name,
				description,
				annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
				parameters: z.object({
					projectId: projectIdParam,
					browser: z
						.enum(['chrome', 'firefox', 'edge'])
						.optional()
						.describe('Release status: select a browser from release history.'),
					artifactDigest: z
						.string()
						.regex(/^[a-f0-9]{64}$/)
						.optional()
						.describe('Release status: select the exact artifact from history.'),
				}),
				execute: async (args, context) => {
					try {
						return JSON.stringify(await bff(context)[method](args))
					} catch (err) {
						return readError(err, missingKeyMessage)
					}
				},
			})
		add({
			name: 'connection_diagnostics',
			description:
				'Verify authentication, granted scopes, supported workspace contracts and actual write permissions (incl. hosted.write, evidence uploads and, for a projectId, CI ingest configuration) and the Pay scopes a key carries. Includes credit balances, the registered tools and, on the local server, `client` {version, latestVersion, updateAvailable}; credentials and secrets are not included. A failed sign-in returns an error that says how to sign in again.',
			annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
			parameters: z.object({}),
			execute: async (_args, context) => {
				try {
					const client = bff(context)
					const [connection, balance] = await Promise.all([
						client.connectionDiagnostics(),
						client.getApiCallerBalance(),
					])
					const update = knownUpdate()
					return JSON.stringify({
						connection,
						balance,
						registeredTools: registeredTools.map((t) => t.name),
						...(update ? { client: update } : {}),
					})
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		for (const [name, method, dryRun] of [
			['diff_project_state', 'diffProjectWorkspace', true],
			['apply_project_patch', 'patchProjectWorkspace', false],
		] as const)
			add({
				name,
				description: dryRun
					? `Preview a three-way metadata diff against a server-held base revision. No writes.${PROVENANCE_HINT}`
					: `Apply a typed project metadata patch with expectedRevision and idempotencyKey. Source and built manifests are stored separately, including unknown keys. Omitted fields are left unchanged; tombstones explicitly delete. No source upload or scaffold overwrite. patch.release records the release that get_release_readiness measures against; patch.storeListings records store listings per store (set_store_listing does the same for one store without the revision bookkeeping). Requires project.write OAuth scope.${PROVENANCE_HINT}`,
				annotations: {
					readOnlyHint: dryRun,
					idempotentHint: true,
					destructiveHint: !dryRun,
					openWorldHint: true,
				},
				parameters: workspacePatchSchema,
				execute: async (args, context) => {
					try {
						return JSON.stringify(await bff(context)[method](args))
					} catch (err) {
						return readError(err, missingKeyMessage)
					}
				},
			})
		add({
			name: 'create_ci_ingest_secret',
			description:
				'Create or rotate the per-project secret the extenshi-evidence-action uses to POST CI evidence (POST /projects/:id/evidence/ingest). The secret is returned only once; the action reads it from the repository GitHub Actions secret EXTENSHI_EVIDENCE_SECRET. Not idempotent: creating again invalidates the previous secret. Requires project.write.',
			annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: true, openWorldHint: true },
			parameters: z.object({ projectId: projectIdParam }),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).createCiIngestSecret(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'upsert_hosted_page',
			description: `Register the project's homepage or support page URL (HTTPS only; the server fetches the public page and hashes the body, so the URL has to be publicly reachable). The registered homepage URL feeds HOMEPAGE_URL when the integration config file is regenerated. Requires hosted.write. API reference: ${HOSTED_PAGES_DOCS}`,
			annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: true },
			parameters: z.object({
				projectId: projectIdParam,
				kind: z
					.enum(['homepage', 'support'])
					.describe('Page to register for the project, either its homepage or support page.'),
				url: z
					.string()
					.url()
					.max(2000)
					.describe(
						'Public HTTPS URL of the selected page. The server fetches the page to record its content hash.',
					),
			}),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).upsertHostedPage(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'verify_hosted_artifact',
			description: `Verify a hosted page actually serves what its record says: re-fetches and compares content. kind=homepage|support compares against the registered body hash (verified | changed | unreachable); kind=privacy checks the published policy version's HTML is what the public page really serves. Requires hosted.write. API reference: ${HOSTED_PAGES_DOCS}`,
			annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: true },
			parameters: z.object({
				projectId: projectIdParam,
				kind: z
					.enum(['homepage', 'support', 'privacy'])
					.describe('Published page to recheck against its recorded content or policy version.'),
			}),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).verifyHostedArtifact(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'remove_hosted_page',
			description: `Remove the project's registered homepage or support page — for a project moving off a URL or a mis-registered address. The public page itself keeps working; only the project record is forgotten. Requires hosted.write. API reference: ${HOSTED_PAGES_DOCS}`,
			annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: true, openWorldHint: true },
			parameters: z.object({
				projectId: projectIdParam,
				kind: z
					.enum(['homepage', 'support'])
					.describe('Page registration to remove, either homepage or support.'),
			}),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).removeHostedPage(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'publish_landing_page',
			description:
				"Publish the project's landing page (homepage) on Extenshi hosting — the same page " +
				'generate_landing_page returns, rendered server-side from the form (no caller HTML is stored) and ' +
				"served at page.extenshi.io/{code}, or at the root of the project's custom domain once it is ACTIVE " +
				'(set_custom_domain). A schema-v2 form (schemaVersion 2; draft_landing_page returns one, ' +
				'preview_landing_page validates it) adds sections, theme tokens, SEO, per-locale pages at {url}/{locale} with ' +
				'hreflang, and llms.txt; pricing plans with offerSku take price and period from the live Pay offer. ' +
				'The code is permanent: republishing creates a new version at the same URL. ' +
				'By default the URL is also registered as the project homepage, which feeds HOMEPAGE_URL. Hosted ' +
				'images are limited to store screenshot URLs (from get_extension) and images uploaded in the Dojo ' +
				'Page generator or with upload_project_media (use its url for local screenshots or a logo); the logo ' +
				'may also be an inline SVG or a raster data: URL. After publishing, the server fetches the public URL: ' +
				'live.status is verified (it serves these bytes), changed or unreachable (with live.detail, e.g. HTTP 404) — ' +
				'only verified means visitors see the page. Returns JSON {url, publicCode, ' +
				'versionNumber, contentHash, bytes, warnings, homepage, live, nextSteps, followUps}; followUps names project languages ' +
				'the form has no locales.<tag> page for. Requires hosted.write. ' +
				`API reference: ${HOSTED_PAGES_DOCS}`,
			parameters: z.object({
				projectId: projectIdParam,
				registerAsHomepage: z
					.boolean()
					.optional()
					.describe(
						'Register the URL as the project homepage (default true). False keeps an existing homepage.',
					),
				...LANDING_FORM_SHAPE,
			}),
			execute: async (args, context) => {
				const { projectId, registerAsHomepage, ...fields } = args
				try {
					const result = (await bff(context).publishLandingPage({
						projectId,
						registerAsHomepage,
						form: landingFormFromArgs(fields) as unknown as Record<string, unknown>,
					})) as Record<string, unknown>
					return JSON.stringify({ ...result, nextSteps: hostedLandingNextSteps(result) })
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'get_landing_page',
			description:
				"The project's hosted landing page: public code, live version, publish state, URL (null when " +
				'unpublished) and the form the live version was rendered from. By default the form comes as a ' +
				'summary (locales, sections, links, logo, size of each field); view "full" returns the form, ' +
				'narrowed by fields and locales when given.',
			parameters: z.object({
				projectId: projectIdParam,
				...LANDING_READ_SHAPE,
			}),
			execute: async ({ projectId, ...options }, context) => {
				try {
					return JSON.stringify(shapeLandingRead(await bff(context).getLandingPage({ projectId }), options))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'unpublish_landing_page',
			description:
				'Take the hosted landing page offline (it answers 404). The public code and version history are ' +
				'kept, so publishing again restores the same URL. A homepage registration that points at this ' +
				`page is removed with it. Requires hosted.write. API reference: ${HOSTED_PAGES_DOCS}`,
			parameters: z.object({ projectId: projectIdParam }),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).unpublishLandingPage(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'draft_landing_page',
			description:
				'Draft a full homepage (schema v2) from what the project already knows: the manifest draft and its ' +
				'store translations, the published page or saved Page generator form, public project media, ' +
				'Extenshi Pay offers (pricing plans bound by SKU), hosted artifacts (privacy policy, uninstall ' +
				'feedback form, license terms), owner decisions (seller.supportContact for supportUrl, pricing for the ' +
				'trial in the FAQ), the newest source/built manifest version and the locales, with built-in headings ' +
				'translated for the languages Extenshi ships. Writes nothing. ' +
				'Returns JSON {form, sources (field → where it came from), todos (what only you can supply — ' +
				'features, how-it-works, real testimonials, translations), problems, previewUrl}. The form is ' +
				'accepted as-is by preview_landing_page and publish_landing_page. The install buttons come from the ' +
				"project's live store listings (set_store_listing); planned or submitted listings stay off the page and " +
				'appear in todos instead. storeUrls overrides them for a store; accentColor sets the brand colour ' +
				'(the server cannot see your Pay SDK theme). Requires project.read.',
			parameters: z.object({
				projectId: projectIdParam,
				storeUrls: z
					.object({
						chrome: z.string().url().max(2000).optional(),
						firefox: z.string().url().max(2000).optional(),
						edge: z.string().url().max(2000).optional(),
					})
					.optional()
					.describe('Store listing URLs, when the project does not have them yet.'),
				accentColor: z
					.string()
					.regex(/^#[0-9a-fA-F]{6}$/)
					.optional()
					.describe(
						'Brand colour #rrggbb for the accent — e.g. theme.primaryColor of the Extenshi Pay SDK config in the extension.',
					),
			}),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).draftLandingPage(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'preview_landing_page',
			description:
				'Validate and render a landing form exactly as publish_landing_page would — same image rules, ' +
				'store-locale check, Pay offer prices and canonical URL — without publishing. Returns JSON ' +
				'{ok, problems: [{path, severity, message, fix}], html (the page for `locale`), url, locales, ' +
				'bytes, contentHash, llmsTxt, warnings}. `ok: false` means publish would refuse the form; every ' +
				'problem says what to change. `html` is byte-for-byte the page publish would serve. ' +
				'Requires project.read.',
			parameters: z.object({
				projectId: projectIdParam,
				locale: z
					.string()
					.max(35)
					.optional()
					.describe('Which locale page to return (default the default locale).'),
				...LANDING_FORM_SHAPE,
			}),
			execute: async (args, context) => {
				const { projectId, locale, ...fields } = args
				try {
					return JSON.stringify(
						await bff(context).previewLandingPage({
							projectId,
							locale,
							form: landingFormFromArgs(fields) as unknown as Record<string, unknown>,
						}),
					)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'list_landing_page_versions',
			description:
				'Version history of the hosted landing page, newest first: versionNumber, createdAt, contentHash, ' +
				'reason (publish | rollback | domain — a canonical switch after the custom domain changed), ' +
				'restoredFromVersion, schemaVersion, locales and which one is live. Requires project.read.',
			parameters: z.object({ projectId: projectIdParam }),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).listLandingVersions(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'rollback_landing_page',
			description:
				'Restore an earlier version of the hosted landing page. History stays append-only: the old form ' +
				"is published as a NEW version, re-rendered with today's URL and Pay offer prices. Returns the " +
				'same JSON as publish_landing_page. Requires hosted.write.',
			parameters: z.object({
				projectId: projectIdParam,
				versionNumber: z
					.number()
					.int()
					.min(1)
					.describe('Published version number to restore, from list_landing_page_versions.'),
				registerAsHomepage: z
					.boolean()
					.optional()
					.describe('Whether the restored page becomes the project homepage.'),
			}),
			execute: async (args, context) => {
				try {
					const result = (await bff(context).rollbackLandingPage(args)) as Record<string, unknown>
					return JSON.stringify({ ...result, nextSteps: hostedLandingNextSteps(result) })
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'get_custom_domain',
			description:
				"The project's custom domain: hostname, status (PENDING → VERIFIED → ACTIVE; FAILED; SUSPENDED when " +
				'the TXT record disappeared), the exact DNS records to set, whether HTTPS for custom domains is ' +
				'enabled on the platform (edgeConfigured) and the next step. Only ACTIVE is served. Requires project.read.',
			parameters: z.object({ projectId: projectIdParam }),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).getCustomDomain(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'set_custom_domain',
			description:
				'Add a custom domain (www.example.com, or the apex) for the homepage and every hosted page of the ' +
				'project (Pro; one hostname per project). Returns the exact DNS records: a CNAME to ' +
				'hosted.extenshi.io (at an apex: CNAME flattening / ALIAS / ANAME, or use www) and a TXT ownership ' +
				'token that stays in place (it is re-checked). Nothing is served until verify_custom_domain confirms the token and the ' +
				'HTTPS certificate is issued; then the homepage is served at the domain root, its canonical and ' +
				'HOMEPAGE_URL switch to it. Replacing the hostname starts over. Requires hosted.write.',
			parameters: z.object({
				projectId: projectIdParam,
				hostname: z
					.string()
					.max(253)
					.describe('Hostname for hosted project pages without a scheme or path, e.g. www.example.com.'),
			}),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).setCustomDomain(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'verify_custom_domain',
			description:
				'Check the custom domain now: looks up the TXT token, requests or refreshes the HTTPS certificate, ' +
				'and moves the status (PENDING/FAILED → VERIFIED → ACTIVE). When it becomes ACTIVE the landing page ' +
				'is republished with the new canonical and HOMEPAGE_URL moves to https://{hostname}/ (the ' +
				'integration file in get_project_state follows). Safe to call repeatedly; DNS changes can take ' +
				'minutes. The platform also re-checks every 6 hours. Requires hosted.write.',
			parameters: z.object({ projectId: projectIdParam }),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).verifyCustomDomain(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'remove_custom_domain',
			description:
				'Remove the custom domain: it stops being served, the certificate is released, and the landing ' +
				'canonical and HOMEPAGE_URL move back to page.extenshi.io/{code}. Remove the DNS records afterwards. ' +
				'Requires hosted.write.',
			parameters: z.object({ projectId: projectIdParam }),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).removeCustomDomain(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'get_install_instructions',
			description:
				'The hosted install instructions page of a project: {page: {publicCode, enabled, publishedAt, ' +
				'input, url} or null, draft, draftProblems} — `draft` is the form saved by the install-instructions ' +
				'tool in the cabinet; `draftProblems` lists why it cannot be published as it is. The page shows store and optional sideload steps for Chrome, Firefox and Edge in the ' +
				'visitor’s browser language (en, es, pt-BR, fr, de, it, ru, ja, ko, zh-CN, ar), the visitor’s own ' +
				'browser first. Free. Requires project.read.',
			parameters: z.object({ projectId: projectIdParam }),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).getInstructionsPage(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'publish_install_instructions',
			description:
				'Publish (or update) the project’s install instructions at a stable public URL ' +
				'(dojo.extenshi.io/instructions/<code>, or https://<custom domain>/instructions). Without `input` ' +
				'the form saved in the cabinet is published (a saved form that does not validate is refused with ' +
				'INSTRUCTIONS_INVALID and its field errors). Store URLs are the https listing links on ' +
				'chromewebstore.google.com, addons.mozilla.org and microsoftedge.microsoft.com; browsers without one ' +
				'are hidden unless none is set. The install steps are translated by Extenshi; `features` are ' +
				'translated with set_page_translations (surface instructions). Returns {publicCode, url, followUps}; ' +
				'followUps names the languages whose features translation is missing or outdated. Free. ' +
				'Requires hosted.write.',
			parameters: z.object({
				projectId: projectIdParam,
				input: z
					.object({
						extensionName: z.string().max(120),
						storeUrls: z
							.object({
								chrome: z.string().max(2048).optional(),
								firefox: z.string().max(2048).optional(),
								edge: z.string().max(2048).optional(),
							})
							.optional(),
						features: z.array(z.string().max(200)).max(20).optional(),
						includeSideload: z.boolean().optional(),
						supportUrl: z.string().max(2048).optional().describe('https:// URL or an email address.'),
					})
					.optional()
					.describe('Extension details, store links and page settings for the installation instructions.'),
			}),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).publishInstructions(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'unpublish_install_instructions',
			description:
				'Take the hosted install instructions offline. The code and URL are kept, so publishing again ' +
				'restores the same URL. Requires hosted.write.',
			parameters: z.object({ projectId: projectIdParam }),
			execute: async (args, context) => {
				try {
					return JSON.stringify(
						await bff(context).setInstructionsEnabled({ projectId: args.projectId, enabled: false }),
					)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'get_page_translations',
			description:
				"The developer-written text on the project's hosted uninstall forms, feedback forms, welcome pages " +
				'and install instructions (the features list), for ' +
				'translation: per page {surface, publicCode, name, defaultLocale, locales, fields [{path, source, ' +
				'label, max, multiline}], status per language [{locale, translated, missing, outdated}], ' +
				'translations}. Languages are the project’s (manifest translations + the targetLocales decision); ' +
				'the install instructions page offers every language its steps come in. ' +
				'Built-in text (buttons, reasons, footers) is translated by Extenshi into en, es, pt-BR, fr, de, ' +
				'it, ru, ja, ko, zh-CN and ar and is not listed. A page is shown in the user’s browser language ' +
				'when the project offers it, otherwise in defaultLocale; an untranslated or outdated field shows ' +
				'its original. Uninstall survey and feedback form text itself is changed with update_uninstall_form / ' +
				'update_feedback_form. Requires project.read.',
			parameters: z.object({ projectId: projectIdParam }),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).getPageTranslations(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'set_page_translations',
			description:
				'Save one language of one uninstall form, feedback form, welcome page or install instructions page: ' +
				'`translations` ' +
				'maps field paths (from ' +
				'get_page_translations) to translated text; the server records which original each translates, so ' +
				'a later edit of the original marks it outdated. An empty string removes a translation. Unknown ' +
				'paths, over-long text and the default language are refused (TRANSLATIONS_INVALID). Placeholders ' +
				'and product names are kept as written. Returns the page’s updated translation status. Requires ' +
				'hosted.write.',
			parameters: z.object({
				projectId: projectIdParam,
				surface: z
					.enum(['uninstall', 'welcome', 'instructions', 'feedback'])
					.describe('Which project page or form the translated fields belong to.'),
				publicCode: z.string().max(40).describe('The page code, from get_page_translations.'),
				locale: z.string().max(35).describe('BCP 47 tag or the _locales spelling (de, pt-BR, pt_BR).'),
				translations: z
					.record(z.string().max(80), z.string().max(2000))
					.describe(
						'Translated text keyed by field paths from get_page_translations. An empty string removes a translation.',
					),
				proposedBy: z.string().max(120).optional().describe('Your agent/tool name, shown to the owner.'),
			}),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).setPageTranslations(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		const legalDocument = z
			.enum(['privacy_policy', 'license_terms'])
			.describe(
				'privacy_policy (hosted policy, Pro) or license_terms (Extenshi Pay license terms & refunds).',
			)
		add({
			name: 'get_legal_translations',
			description:
				"Translated copies of the project's published privacy policy or license terms. The English " +
				'version is the binding text and stays at the base URL; each translation lives at ' +
				'<url>/<locale>, says it is a translation for convenience and links to the English original. ' +
				'Extenshi translates its own template text (en, es, pt-BR, fr, de, it, ru, ja, ko, zh-CN, ar); ' +
				'what you translate is listed in fields: `section:<id>` for a section the author edited or added ' +
				'(translate the whole section, heading line included) and `answer:<field>` for free-text answers ' +
				'inside template sentences (e.g. a retention period). A section without a current translation is ' +
				'shown in English. Returns {defaultLocale: "en", locales, fields, status per language, ' +
				'translations, urls}. Languages are the project’s (manifest translations + targetLocales). ' +
				'Requires a published document; privacy_policy needs project.read, license_terms pay.read.',
			parameters: z.object({ projectId: projectIdParam, document: legalDocument }),
			execute: async ({ projectId, document }, context) => {
				try {
					const client = bff(context)
					return JSON.stringify(
						document === 'privacy_policy'
							? await client.getPrivacyPolicyTranslations({ projectId })
							: await client.getLicenseTermsTranslations({ projectId }),
					)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'set_legal_translations',
			description:
				'Save one language of the privacy policy or license terms translation: `translations` maps field ' +
				'paths from get_legal_translations to text. A `section:<id>` text is accepted as exactly one ' +
				'section: its "## " heading line first ("# " for `section:lead`) and no other heading. ' +
				'The server records which English text each translates, so a later edit marks it outdated; an ' +
				'empty string removes one. Only the project’s languages are accepted (TRANSLATIONS_INVALID ' +
				'otherwise). Nothing changes in the English original. privacy_policy needs hosted.write and a ' +
				'Pro project; license_terms needs pay.write.' +
				(oauth
					? ' Through this connection the texts are stored as a proposal (status pending_approval) and go ' +
						'live only when the owner approves them in Dojo; get_approval returns the outcome.'
					: ' With this connection’s API key a save goes live at once on the translated page, without the ' +
						'owner’s approval; only the hosted connector (OAuth) stores it as a proposal.'),
			parameters: z.object({
				projectId: projectIdParam,
				document: legalDocument,
				locale: z.string().max(35).describe('BCP 47 tag or the _locales spelling (de, pt-BR, pt_BR).'),
				translations: z
					.record(z.string().max(300), z.string().max(16000))
					.describe(
						'Translated legal text keyed by field paths from get_legal_translations. An empty string removes a translation.',
					),
				sources: z
					.record(z.string().max(300), z.string().max(64000))
					.optional()
					.describe(
						'The `source` of each field as get_legal_translations returned it; a save whose English has changed since is refused (TRANSLATIONS_STALE).',
					),
			}),
			execute: async ({ document, ...args }, context) => {
				try {
					const client = bff(context)
					return JSON.stringify(
						document === 'privacy_policy'
							? await client.setPrivacyPolicyTranslations(args)
							: await client.setLicenseTermsTranslations(args),
					)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		// get_license_terms_questionnaire / draft_license_terms (project.read, read-only).
		registerLicenseTermsTools(add, bff, (err) => readError(err, missingKeyMessage), { oauth })
		// list/get/update/preview_uninstall_form + find_brand_mentions (project.read / hosted.write).
		registerUninstallFormTools(add, bff, (err) => readError(err, missingKeyMessage))
		// list/get/create/update/preview_feedback_form + list_feedback_responses (project.read / hosted.write).
		registerFeedbackFormTools(add, bff, (err) => readError(err, missingKeyMessage))
		// A local filesystem exists only where local artifacts do (stdio).
		const localFiles = caps.has('scan')
		// Custom HTML takes a developer key and a workspace file, so the hosted connector never lists it.
		if (!oauth && localFiles) registerCustomHtmlTools(add, bff, (err) => readError(err, missingKeyMessage))
		add({
			name: 'upload_project_media',
			description:
				"Upload a logo or screenshot (PNG, JPEG or WebP, up to 2 MB) to the project's PUBLIC media store — " +
				'the same store the Dojo Page generator uploads into — and get a stable https URL that ' +
				'publish_landing_page accepts as screenshots[].url or logoUrl. The server checks the file by content ' +
				'(magic bytes), strips EXIF/XMP/text metadata and anything after the image end marker, bounds the ' +
				'dimensions (16–4096 px) and enforces a per-project quota (100 files / 50 MB, Dojo uploads included); ' +
				'identical bytes return the same URL without using quota. SVG is refused: rasterize it first ' +
				'(CLI: extenshi icon store-assets) or pass an inline logo as logoSvg. ' +
				(localFiles
					? 'Pass filePath (a file inside the workspace) or dataBase64 + mime. '
					: 'Pass dataBase64 + mime (this connection has no access to local files). ') +
				'Store screenshots come from the CLI: extenshi screenshots. Returns JSON {url, sha256, mime, bytes, ' +
				'width, height, strippedBytes, deduplicated, quota}. Requires hosted.write. ' +
				`CLI: extenshi media upload <file> --project <id>. API reference: ${HOSTED_PAGES_DOCS}`,
			parameters: z.object({
				projectId: projectIdParam,
				filePath: z
					.string()
					.min(1)
					.max(4096)
					.optional()
					.describe('Image file inside the workspace (local stdio server only).'),
				dataBase64: z
					.string()
					.min(1)
					.max(Math.ceil(PROJECT_MEDIA_MAX_BYTES / 3) * 4 + 16)
					.optional()
					.describe('The raw image, base64-encoded (no data: prefix). Use with mime.'),
				mime: z.enum(PROJECT_MEDIA_MIME_TYPES).optional().describe('Required with dataBase64.'),
			}),
			execute: async (args, context) => {
				let payload: { mime: ProjectMediaMime; dataBase64: string }
				try {
					if (args.filePath && args.dataBase64)
						throw new ProjectMediaInputError('Pass filePath OR dataBase64, not both.')
					if (args.filePath) {
						if (!localFiles)
							throw new ProjectMediaInputError(
								'filePath works only with the local stdio server; send dataBase64 + mime instead.',
							)
						const read = await readWorkspaceImage(args.filePath)
						payload = { mime: read.mime, dataBase64: read.dataBase64 }
					} else if (args.dataBase64) {
						if (!args.mime) throw new ProjectMediaInputError('mime is required with dataBase64.')
						checkInlineImage(args.dataBase64, args.mime)
						payload = { mime: args.mime, dataBase64: args.dataBase64 }
					} else throw new ProjectMediaInputError('Pass filePath or dataBase64 + mime.')
				} catch (err) {
					if (err instanceof ProjectMediaInputError) throw new UserError(err.message)
					throw err
				}
				try {
					return JSON.stringify(
						await bff(context).uploadProjectMedia({ projectId: args.projectId, ...payload }),
					)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'list_hosted_pages',
			description:
				'List the project registered hosted pages (homepage/support) with their verification status, content hash and last check time.',
			annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
			parameters: z.object({ projectId: projectIdParam }),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).listHostedPages(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'record_project_evidence',
			description:
				'Sending metadata to Dojo requires author consent. Smoke is installed evidence. Browser matrix results stay separate from unit tests. Record test/scan/listing/privacy/payment evidence metadata bound to a browser, artifact hash and input hash. Source is local or agent; CI evidence is written only by the verified ingest endpoint. Attachment files upload via the CLI (extenshi evidence push --attach); this tool records metadata only. Requires evidence.write OAuth scope.' +
				PROVENANCE_HINT,
			annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: true },
			parameters: agentEvidenceSchema,
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).recordProjectEvidence(args))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		const research =
			!oauth && deps.buildMap && toolAllowed('plan_extension_mvp', deps.policy) ? mvpResearch() : undefined
		if (research)
			add({
				name: 'plan_extension_mvp',
				description:
					'Draft user tasks and acceptance checks before creating a project. Free, local, no writes. Reuse research.sourceId from the last 32 market_overview, search_extensions, get_extension or get_reviews results in this process. Only Firefox and Edge excerpts can support review themes. Read budgets estimate how many credits to allow.',
				annotations: {
					title: 'Plan extension MVP',
					readOnlyHint: true,
					idempotentHint: true,
					openWorldHint: false,
				},
				parameters: mvpParameters,
				execute: async (args) => research.plan(args, mapAllowed),
			})
		const catalog = (tool: CatalogTool, payload: unknown, request: SampleRequest) =>
			research ? research.capture(tool, payload, request) : renderCatalogPayload(payload)
		add({
			name: 'search_extensions',
			description:
				'Search the cross-store extension catalog (Chrome, Firefox, Edge). Costs 1 read. A free-text query matches ' +
				'the listing name and description, and also the features extracted for the extension ' +
				'(what it does). A result that matched through a feature lists it in `matchedFeatures`. ' +
				'Features are extracted for part of the catalog, so a result without `matchedFeatures` ' +
				'may still have the function. ' +
				'All filters (rating/reviews thresholds, store, category, pricing, risk, permissions, ' +
				'freshness, manifest version, trader status) are applied server-side by the catalog ' +
				'database, so a filtered request returns only the matching subset. `skip` pages through ' +
				'large result sets. ' +
				`${describeStoreConstraints()} ` +
				'Returns a compact list for market research and competitive analysis.',
			parameters: z.object({
				query: z
					.string()
					.optional()
					.describe('Free-text search query: a name, keywords, or a function such as "picture in picture".'),
				stores: z
					.array(z.enum(['CHROME', 'FIREFOX', 'EDGE']))
					.optional()
					.describe('Stores to search: CHROME, FIREFOX and/or EDGE.'),
				categories: z.array(z.string()).optional().describe('Catalog category slugs to include.'),
				pricing: z
					.array(z.enum(['FREE', 'FREEMIUM', 'IN_APP_PURCHASES', 'SUBSCRIPTION']))
					.optional()
					.describe('Pricing models to include.'),
				risk: z
					.array(z.enum(['NONE', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL']))
					.optional()
					.describe('Risk categories to include.'),
				permissions: z.array(z.string()).optional().describe('Only extensions requesting these permissions.'),
				minRating: z.number().min(0).max(5).optional().describe('Only ratings ≥ this (0–5).'),
				maxRating: z.number().min(0).max(5).optional().describe('Only ratings ≤ this (0–5).'),
				minWeeklyDownloads: z
					.number()
					.min(0)
					.optional()
					.describe(
						'Minimum weekly downloads — FIREFOX-ONLY metric (not reported by Chrome/Edge). ' +
							'Chrome/Edge popularity is available through sortBy:"popular". A request combining ' +
							'it with a Chrome/Edge-only `stores` filter is rejected.',
					),
				minReviews: z.number().min(0).optional().describe('Minimum number of store reviews/ratings.'),
				updatedWithin: z
					.enum(['30d', '90d', '1y', 'stale'])
					.optional()
					.describe('Freshness: updated within 30d / 90d / 1y, or "stale" (older than 1y).'),
				manifestVersions: z
					.array(z.union([z.literal(2), z.literal(3)]))
					.optional()
					.describe('Manifest version(s): 2 and/or 3.'),
				traderStatuses: z
					.array(z.enum(['TRADER', 'NON_TRADER']))
					.optional()
					.describe('EU DSA trader status.'),
				monetizationModels: z
					.array(z.enum(['FREE', 'ONE_TIME', 'SUBSCRIPTION', 'FREEMIUM', 'DONATIONS', 'ADS']))
					.optional()
					.describe('Author-declared monetization model (questionnaire).'),
				hasPaywall: z.boolean().optional().describe('Author-declared paywall present.'),
				isOpenSource: z.boolean().optional().describe('Author-declared open source.'),
				noTelemetry: z.boolean().optional().describe('Author-declared no telemetry.'),
				collectsHealthData: z.boolean().optional().describe('Author-declared collects health data.'),
				includeDelisted: z
					.boolean()
					.optional()
					.describe('Whether extensions whose store listing was removed are included (default: excluded).'),
				sortBy: z
					.enum(['relevance', 'popular', 'rating', 'recent', 'name', 'safety', 'trader', 'size'])
					.optional()
					.describe('Sort field (default: popular, or relevance when a query is given).'),
				sortOrder: z.enum(['asc', 'desc']).optional().describe('Sort direction (default: desc).'),
				skip: z.number().int().min(0).optional().describe('Offset for pagination (default: 0).'),
				limit: z.number().int().min(1).max(25).default(20).describe('Max results to return (1–25).'),
			}),
			execute: async (args, context) => {
				try {
					const conflict = validateSearchFilters(args as Record<string, unknown>)
					if (conflict) throw new UserError(conflict)
					const limit = args.limit ?? 20
					const result = await bff(context).searchExtensions({
						query: args.query,
						stores: args.stores,
						categories: args.categories,
						pricingModels: args.pricing,
						riskCategories: args.risk,
						permissions: args.permissions,
						minRating: args.minRating,
						maxRating: args.maxRating,
						minWeeklyDownloads: args.minWeeklyDownloads,
						minReviews: args.minReviews,
						updatedWithin: args.updatedWithin,
						manifestVersions: args.manifestVersions,
						traderStatuses: args.traderStatuses,
						monetizationModels: args.monetizationModels,
						hasPaywall: args.hasPaywall,
						isOpenSource: args.isOpenSource,
						noTelemetry: args.noTelemetry,
						collectsHealthData: args.collectsHealthData,
						includeDelisted: args.includeDelisted,
						sortBy: args.sortBy ?? (args.query ? 'relevance' : 'popular'),
						sortOrder: args.sortOrder,
						skip: args.skip,
						take: limit,
					})
					return catalog('search_extensions', shapeSearch(result, limit), {
						query: args.query,
						stores: args.stores,
						sort: args.sortBy ?? (args.query ? 'relevance' : 'popular'),
					})
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})

		add({
			name: 'get_extension',
			description:
				'Costs 1 read. Get full catalog detail for one extension: metadata, per-store ratings, install counts, ' +
				'categories, and a security badge. Identify it by numeric catalog `extension_id` OR by its ' +
				'`store_id` (the id in the store URL; add `store` for a Chrome/Edge id).',
			parameters: z.object({ ...EXTENSION_REF_SHAPE }),
			execute: async (args, context) => {
				try {
					const client = bff(context)
					const extensionId = await resolveExtensionId(client, args)
					const result = await client.getExtensionById(extensionId)
					if (!result) throw new UserError(`No extension found with catalog ID ${extensionId}.`)
					return catalog('get_extension', shapeExtension(result), { extensionId })
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})

		add({
			name: 'get_reviews',
			description:
				'Costs 1 read per page. Get store user reviews for one extension from Firefox Add-ons and Edge Add-ons: star rating, ' +
				'a short review excerpt, date and language, plus a store-level `aggregate` (rating, count, ' +
				'reviews link). Chrome Web Store review rows are NOT returned (their text cannot be redistributed) — ' +
				'for a Chrome extension the `aggregate` (with a link to the store reviews tab) is the only public ' +
				'review content. Reviewer identity is intentionally omitted. ' +
				'Paginated newest-first by default (or by highest rating); `cursor` takes the `nextCursor` ' +
				'from a previous call. Cursors are sort-specific: a cursor is valid only with the `sort` ' +
				'it was issued for. Reads existing scraped reviews; `min_rating` narrows to positive or ' +
				'critical feedback.',
			parameters: z.object({
				...EXTENSION_REF_SHAPE,
				limit: z.number().int().min(1).max(50).default(20).describe('Max reviews to return (1–50).'),
				cursor: z
					.number()
					.int()
					.optional()
					.describe('Pagination cursor: the `nextCursor` value returned by a previous call.'),
				language_id: z.number().int().optional().describe('Only reviews in this catalog language id.'),
				min_rating: z
					.number()
					.int()
					.min(1)
					.max(5)
					.optional()
					.describe('Only reviews with a star rating ≥ this (1–5).'),
				sort: z
					.enum(['recent', 'rating'])
					.optional()
					.describe('Order by newest first (default) or highest rating.'),
			}),
			execute: async (args, context) => {
				try {
					const client = bff(context)
					const extensionId = await resolveExtensionId(client, args)
					const limit = args.limit
					const result = await client.getReviews({
						extensionId,
						limit,
						cursor: args.cursor,
						languageId: args.language_id,
						minRating: args.min_rating,
						sort: args.sort ?? 'recent',
					})
					return catalog('get_reviews', shapeReviews(result, limit), {
						extensionId,
						sort: args.sort ?? 'recent',
						minRating: args.min_rating,
						languageId: args.language_id,
						cursor: args.cursor,
					})
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})

		add({
			name: 'get_security',
			description:
				'Get the security analysis for an extension: safety score (0–100, higher = safer — the ' +
				'same coefficient the website shows), risk category, finding counts by ' +
				'severity, and the top grouped findings (scanner, rule, severity, count). Also returns ' +
				'an approximate install-dialog preview computed from the store-listed permissions ' +
				'(consolidated + deduped), available even for unscanned extensions. Reads existing scan results — does not trigger a new scan. ' +
				'Identify the extension by numeric `extension_id` OR `store_id` (+`store` for Chrome/Edge). ' +
				'NB: this tool costs 3 read credits (it fetches security, risk, and install-preview data).',
			parameters: z.object({ ...EXTENSION_REF_SHAPE }),
			execute: async (args, context) => {
				try {
					const client = bff(context)
					const extensionId = await resolveExtensionId(client, args)
					// getExtensionById carries `installDialogPreview` (a manifest transform,
					// independent of scanning) — fetch it alongside the scan data so the
					// security view always includes the install prompt the user would see.
					const [security, riskSummary, extension] = await Promise.all([
						client.getSecurityData(extensionId).catch(() => null),
						client.getRiskSummary(extensionId).catch(() => null),
						client.getExtensionById(extensionId).catch(() => null),
					])
					const installDialogPreview =
						extension && typeof extension === 'object'
							? (extension as Record<string, unknown>).installDialogPreview
							: null
					return renderCatalogPayload(shapeSecurity(security, riskSummary, installDialogPreview))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})

		add({
			name: 'get_risk_by_store_ids',
			description:
				'Look up the safety score and risk category for MANY extensions at once, addressed by their ' +
				'STORE ids (the id in the store URL) — the inventory case: you have a list of what a user has ' +
				`installed and need risk for all of it. Up to ${MAX_BATCH_EXTENSIONS} extensions per call, and ` +
				'the WHOLE call costs 1 read credit (not 1 per extension; get_security costs 3 credits ' +
				'per extension). Returns safety score (0–100, higher ' +
				'= safer, the same number the website shows), risk category, severity counts, last scan date ' +
				'and the catalog URL per extension. Each store id is resolved through its cross-store cluster ' +
				'to the same listing the extension page renders, so these answers agree with the website. ' +
				'`store` is REQUIRED per entry — Chrome and Edge ids share one format. An extension with no ' +
				'score has not been scanned yet (`scanned: false`); ids with no catalog listing come back ' +
				'under `notInCatalog`. Neither means "safe". The full findings list of ONE extension comes ' +
				'from get_security.',
			parameters: z.object({
				extensions: z
					.array(
						z.object({
							store_id: z
								.string()
								.min(1)
								.max(100)
								.describe('The extension id from its store URL, e.g. "cjpalhdlnbpafiamejdnhcphjbkeiagm".'),
							store: z
								.enum(['CHROME', 'FIREFOX', 'EDGE'])
								.describe('Which store this id belongs to. Required — Chrome and Edge ids look identical.'),
						}),
					)
					.min(1)
					.max(MAX_BATCH_EXTENSIONS)
					.describe(
						`The extensions to look up (max ${MAX_BATCH_EXTENSIONS}). A longer list takes several ` +
							`calls of up to ${MAX_BATCH_EXTENSIONS}; each call costs 1 read credit.`,
					),
			}),
			execute: async (args, context) => {
				try {
					const refs = args.extensions.map((e) => ({ storeId: e.store_id, store: e.store }))
					const rows = await bff(context).getSecuritySummaryBatch({ extensions: refs })
					return renderCatalogPayload(shapeStoreRiskBatch(rows, refs))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})

		add({
			name: 'market_overview',
			description:
				'Budget 2 reads with query/store/category filters or 3 catalog-wide. Aggregate catalog market intelligence. Called with NO arguments it returns a full ' +
				'CATALOG-WIDE overview: totals, store split, the category tree, and the extended facet ' +
				'breakdown — Manifest V2/V3 adoption, sensitive-permission histogram, security risk-tier ' +
				'distribution, trader status, update-recency, and review-count buckets. Pass a `query` ' +
				'(and/or store/category filters) to scope those facets to a search result set instead.',
			parameters: z.object({
				query: z.string().optional().describe('Optional query to scope facets to a search.'),
				stores: z
					.array(z.enum(['CHROME', 'FIREFOX', 'EDGE']))
					.optional()
					.describe('Stores included in the overview, for example CHROME and FIREFOX.'),
				categories: z
					.array(z.string())
					.optional()
					.describe('Catalog category slugs to include in the totals.'),
				facets: z
					.array(z.enum(MARKET_FACETS))
					.optional()
					.describe(
						'Facet groups to include: stats, stores, categories, extended, questionnaire, downloads; all groups when omitted.',
					),
				top_n: z
					.number()
					.int()
					.min(1)
					.max(MAX_MARKET_TOP_N)
					.optional()
					.describe(
						`Entries kept per open-ended list (category tree levels, permissions, target sites), largest first. Default ${DEFAULT_MARKET_TOP_N}; \`truncated\` reports what was cut.`,
					),
			}),
			execute: async (args, context) => {
				try {
					const client = bff(context)
					const shapeOpts = { facets: args.facets, topN: args.top_n }
					const scoped = Boolean(args.query?.trim() || args.stores?.length || args.categories?.length)
					const overview = (payload: unknown) =>
						catalog('market_overview', payload, {
							query: args.query,
							scoped,
							stores: args.stores,
							categories: args.categories,
						})

					// Search-scoped: progressive-narrowing facets over the match set.
					if (scoped) {
						const [stats, facets] = await Promise.all([
							client.getStats().catch(() => null),
							client
								.getSearchFacets({ query: args.query, stores: args.stores, categories: args.categories })
								.catch(() => null),
						])
						return overview(
							shapeMarketOverview(
								{ scope: 'search', stats: stats ?? undefined, facets: facets ?? undefined },
								shapeOpts,
							),
						)
					}

					// Catalog-wide: the unscoped search facets are all-zero by design, so build the
					// overview from the dedicated catalog-wide procedures (cached server-side).
					const STORE_LABELS: Record<string, string> = {
						CHROME: 'Chrome Web Store',
						FIREFOX: 'Firefox Add-ons',
						EDGE: 'Edge Add-ons',
					}
					const [stats, extended, categoryTree] = await Promise.all([
						client.getStats().catch(() => null),
						client.getExtendedFilterFacets().catch(() => null),
						client.getCategoryTree().catch(() => null),
					])
					const storeDistribution =
						(stats as { storeDistribution?: Array<{ store: string; count: number }> } | null)
							?.storeDistribution ?? []
					const stores = storeDistribution.map((r) => ({
						name: r.store,
						count: r.count,
						label: STORE_LABELS[r.store] ?? r.store,
					}))
					return overview(
						shapeMarketOverview(
							{
								scope: 'catalog-wide',
								stats: stats ?? undefined,
								facets: {
									stores,
									categoryTree: categoryTree ?? undefined,
									extended: extended ?? undefined,
								},
								note: 'Monetization and download-volume facets are computed only for a query-scoped overview.',
							},
							shapeOpts,
						),
					)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})

		add({
			name: 'get_credit_balance',
			description:
				'Report your remaining Extenshi credits — for checking whether a large request fits the ' +
				'balance before running it. Returns every credit pool of the signed-in Extenshi account: `read` (spent one-per-call by ' +
				'search_extensions / get_extension / get_reviews / get_risk_by_store_ids — the ' +
				'last one covers up to 40 extensions for that single credit. Budget 3 for get_security and 2 for filtered or 3 for catalog-wide market_overview) and ' +
				'`scan` (spent by scan_extension), plus `icon` and `inventory`. Each pool reports `remaining` — the ' +
				'number that actually gates calls (one-time free grant + purchased credits) — and `freeRemaining` ' +
				'(how much of the one-time, non-renewing signup grant is left). FREE to call: checking the balance ' +
				'spends no credit. Fetching N extensions takes read.remaining ≥ N (≥ 3N with get_security ' +
				'on each).',
			parameters: z.object({}),
			execute: async (_args, context) => {
				try {
					const balance = await bff(context).getApiCallerBalance()
					return JSON.stringify(balance, null, 2)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})

		// ── The developer's OWN projects ───────────────────────────────────────
		//
		// Extenshi holds the state of an extension project — its type, its
		// manifest, its live hosted pages — so an agent can read that instead of
		// being told it again in prose, and so what it builds matches what the
		// developer already configured. Both are FREE: credits pay for catalog
		// data about other people's extensions, never for your own work.
		add({
			name: 'get_approval',
			description:
				'Report where a proposed change stands (any pending_approval response: the hosted connector’s proposals, ' +
				'and request_license_terms_publication on any connection): pending (waiting for the owner in Dojo), ' +
				'applying, applied, rejected, failed, expired or superseded. For a regression repair check result.pullRequestUrl, since a branch may exist without a PR. Local store grants can also be approved, revoked, dispatching, submitted or uncertain. ' +
				'Takes the approvalId from a pending_approval response. Approving happens only in Dojo, by the owner; ' +
				'this tool only reads. FREE — spends no credit.',
			parameters: z.object({
				approvalId: z.string().uuid().describe('approvalId from a pending_approval response.'),
			}),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).getApproval(args), null, 2)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})

		add({
			name: 'list_my_projects',
			description:
				"List the extension projects owned by the signed-in Extenshi account — the developer's own workspaces on " +
				'extenshi.io. Returns id, name, status, target browsers, the bound GitHub repo (if any) and ' +
				'the claimed store listing (if any). Applies when the developer refers to "my extension" or ' +
				'"my project": the returned id is what get_project_state takes. `storeListings` is where each ' +
				'project is listed per store (planned / submitted / live — set_store_listing records it). FREE — reading your own ' +
				'projects spends no credit.',
			parameters: z.object({}),
			execute: async (_args, context) => {
				try {
					return JSON.stringify(await bff(context).listMyProjects(), null, 2)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})

		add({
			name: 'get_project_state',
			description:
				"Read one of the developer's own projects as state you can build from: the extension TYPES " +
				'they picked (popup / side panel / page enhancer / in-page assistant), the required ' +
				'permissions those types force, the exact manifest.json the project produces for each target ' +
				'browser, the files that type needs, live hosted URLs (uninstall survey), and an index of ' +
				'every saved tool state with its size. It reflects the site configuration at the time of the ' +
				'call; later changes on the site appear in a later read. The additive workspace envelope ' +
				'holds revisioned local observations separately from these scaffold drafts; its ' +
				'`document.storeListings` is where the project is listed per store (status planned / submitted / live, ' +
				'url, itemId, Edge productId; set_store_listing records it). It also returns ' +
				'the integration contract: `integration.file` is the exact content for `integration.path` ' +
				'that wires the extension to this project. Those bytes carry a fingerprint extenshi.io uses ' +
				"to tell the developer's edits from its own; a reassembled equivalent file lacks it, and the " +
				'site then stops managing the values in it. `integration.unwired` lists the links this ' +
				'project has not set up yet (no URLs exist for them). Tool-state payloads are NOT inlined by ' +
				'default (a single row can be 256 KiB); includeToolStates selects which keys to inline. ' +
				'Manifests come as summaries by default (version, top-level keys, size, digest, origin ' +
				'imported/generated, and which keys of each drafted manifest differ from the imported ' +
				'source/built one); pass manifests "full" for the bodies, or get_project_scaffold for one ' +
				"browser's manifest file. `staleNames` is null until the project is renamed; after a rename it " +
				'lists the earlier names (`earlierNames`), every hosted field that still holds one (`mentions`, ' +
				'at most 20, each with the tool that fixes it; `total`, `truncated`) and a `warning` sentence — ' +
				'find_brand_mentions with those names returns them all. License terms and Pay offers are ' +
				'searched only with pay.read (otherwise listed in `skipped`). ' +
				'`localization` is every server-side translation the project still lacks: {defaultLocale, locales, complete, ' +
				'missing, outdated, next, surfaces [{kind (pay_offers | license_terms | privacy_policy | hosted_page | ' +
				'landing_page), name, missing, outdated, locales [{locale, total, missing, outdated}], fixWith {read, write, args}}]}; ' +
				'`next` is one sentence naming the largest gap and its tools. Pay surfaces need pay.read (otherwise `skipped`); ' +
				"the extension's own _locales files are not part of it (localize_workflow covers those). " +
				'FREE — spends no credit. Type definitions are in list_extension_templates.' +
				buildMapNote,
			parameters: z.object({
				projectId: z.string().describe('Project id from list_my_projects.'),
				...(readBuildMap ? { projectDir: projectDirParam } : {}),
				includeToolStates: z
					.array(z.string())
					.optional()
					.describe(
						'Tool keys whose saved payload to inline, e.g. ["manifest-generator", "privacy-policy-generator"]. When omitted, only the index is returned.',
					),
				manifests: z
					.enum(['summary', 'full'])
					.optional()
					.describe(
						'"summary" (default): each manifest as version, keys, size and digest — the same digest release.manifestDigest (built) and release.sourceManifestDigest (source) carry. "full": the drafted manifests and the imported source/built manifests in full (can be ~60 KB).',
					),
			}),
			execute: async (args, context) => {
				try {
					const [state, buildMap] = await Promise.all([
						bff(context).getMyProjectState({
							projectId: args.projectId,
							includeToolStates: args.includeToolStates,
							manifests: args.manifests ?? 'summary',
						}),
						buildMapOf((args as { projectDir?: string }).projectDir),
					])
					return JSON.stringify(withBuildMap(state, buildMap))
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})

		add({
			name: 'get_project_scaffold',
			description:
				"The starter extension one of the developer's own projects produces, as FILES ready to " +
				'write: manifest.json for the target browser, the background worker, the panel or ' +
				"content-script files that project's types need, placeholder icons, and " +
				'src/extenshi.config.js. The config carries a fingerprint that lets extenshi.io recognise ' +
				"the repository as this project's; a hand-rebuilt config lacks it, and the site then stops " +
				'managing those values. Intended for a NEW extension: it is a complete starter set whose ' +
				'files would replace same-named files in an existing repository. The default matches the site. ' +
				'An explicit task, framework or module adds build files and an Extenshi CLI test. Preview lists paths and permissions. ' +
				'No files are written. One browser per call. ' +
				'FREE — spends no credit.',
			parameters: z.object({
				projectId: z.string().describe('Project id from list_my_projects.'),
				...templateFilters,
				browser: templateFilters.browser.describe(
					"Target browser, defaulting to the project's first declared target.",
				),
				preview: z
					.boolean()
					.optional()
					.describe(
						'When true, file paths and sizes, permissions and a test example replace full file contents.',
					),
			}),
			execute: async (args, context) => {
				try {
					const scaffold = await bff(context).getMyProjectScaffold({
						projectId: args.projectId,
						browser: args.browser,
					})
					return JSON.stringify(projectScaffold(scaffold, args), null, 2)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
		add({
			name: 'list_privacy_policy_versions',
			description:
				"List hosted privacy-policy versions for one of the developer's Pro projects: version number, " +
				'kind (generated / edited / ai_updated / reverted), and which one is live. The public URL is ' +
				'in get_project_state hostedArtifacts.privacyPolicy. Pro only — a free project returns ' +
				'PROJECT_PREMIUM_REQUIRED. Does not spend a credit.',
			parameters: z.object({
				projectId: z.string().describe('Project id from list_my_projects.'),
			}),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).listPrivacyPolicyVersions(args), null, 2)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})

		add({
			name: 'get_privacy_policy_version',
			description:
				'Read the markdown (and HTML) of one hosted privacy-policy version; version numbers come from ' +
				'list_privacy_policy_versions. Pro only. Does not spend a credit.',
			parameters: z.object({
				projectId: z.string().describe('Project id from list_my_projects.'),
				versionNumber: z
					.number()
					.int()
					.positive()
					.describe('Version number from list_privacy_policy_versions.'),
			}),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).getPrivacyPolicyVersion(args), null, 2)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})

		add({
			name: 'publish_privacy_policy',
			description:
				'Publish a hosted privacy policy for a Pro project. Changes the live public policy page. ' +
				'Without bodyMarkdown it generates the policy from the saved form and manifest (the first ' +
				'version is produced this way); with bodyMarkdown it publishes that edited (or AI-updated) ' +
				'draft at the same public URL. Once published, PRIVACY_POLICY_URL in the integration.file ' +
				'from get_project_state is the hosted URL. Pro only.' +
				(oauth
					? ' Through this connection the text (generated now when bodyMarkdown is omitted) is stored as a proposal (status pending_approval) and shown to the owner in Dojo; nothing is published until they approve it, and get_approval returns the outcome.'
					: ' With this connection’s API key the new version goes live at once, without the owner’s approval; only the hosted connector (OAuth) stores it as a proposal. ' +
						'The CLI command `extenshi privacy publish <file.md>` sends a file’s exact bytes and checks the stored text against it.') +
				' `followUps` [{tool, readFirst, args, reason}] names the translations the new version leaves missing or outdated (set_legal_translations).',
			parameters: z.object({
				projectId: z.string().describe('Project id from list_my_projects.'),
				bodyMarkdown: z
					.string()
					.optional()
					.describe(
						'Full policy markdown. When omitted, the policy is generated from the saved form and manifest.',
					),
				kind: z
					.enum(['generated', 'edited', 'ai_updated', 'reverted'])
					.optional()
					.describe(
						'How this version was produced. Default: generated if no markdown, edited if markdown is set.',
					),
			}),
			execute: async (args, context) => {
				try {
					return JSON.stringify(await bff(context).publishPrivacyPolicy(args), null, 2)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})

		add({
			name: 'update_privacy_policy_with_ai',
			description:
				"Propose an updated privacy policy that keeps the author's custom wording and adds sections " +
				'required by new permissions or data practices. Returns proposedMarkdown only; nothing goes ' +
				'live. aiStep states whether the AI step ran (ran | did_not_run | discarded | not_needed) and ' +
				'notice says why; unless aiStep is ran, proposedMarkdown is a deterministic section merge, not an ' +
				'AI draft. conflictHeadings and missingCategories list what still needs a manual edit. Publishing ' +
				'is a separate step (publish_privacy_policy with the returned kind). Requires a policy that is ' +
				'already published. Pro only.',
			parameters: z.object({
				projectId: z.string().describe('Project id from list_my_projects.'),
			}),
			execute: async (args, context) => {
				try {
					return JSON.stringify(
						describePrivacyAiUpdate(await bff(context).updatePrivacyPolicyWithAi(args)),
						null,
						2,
					)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
			},
		})
	}

	// ── Documentation (free; no API key required) ──────────────────────────────
	if (caps.has('docs')) {
		add({
			name: 'get_development_guide',
			description:
				'For extension-development tasks: returns the complete tool inventory for THIS connection, ' +
				'the Extenshi service directory with access requirements and docs links, GitHub/code placement ' +
				'guidance, and the ordered workflow from idea and repository through implementation, assets, ' +
				'privacy, tests/CI, store submission and maintenance, plus store media: the scenes.json format for ' +
				'CLI screenshots (per-locale store screenshots) and listing artwork sizes per store. Distinguishes ' +
				'MCP tools from cabinet, CLI and external steps. Free; no key, account lookup or network request.',
			parameters: z.object({
				sections: z
					.array(z.enum(['all', ...GUIDE_SECTIONS.filter((section) => section !== 'buildMap' || mapAllowed)]))
					.optional()
					.describe(
						'Full guide sections to include: tools, localActions, services, repository, workflow, handoff, storeMedia, or all. ' +
							'Omitted: a compact overview with tool names, workflow stages and a table of contents.',
					),
			}),
			execute: async (args) =>
				JSON.stringify(
					buildDevelopmentGuide(registeredTools, args?.sections, (name) => toolAllowed(name, deps.policy)),
					null,
					2,
				),
		})

		add({
			name: 'search_docs',
			description:
				'Search the official Extenshi documentation (docs.extenshi.io) — product guides plus the ' +
				'full @extenshi/cli command reference (scan, review-risk, publish, login). Applies to ' +
				'"how do I…" questions and to exact CLI commands and flags. Free: reads public docs, no ' +
				'API key or quota required. Without a query it lists every available documentation page.',
			parameters: z.object({
				query: z
					.string()
					.optional()
					.describe(
						'What to look up, e.g. "scan a zip in CI", "review-risk flags", "publish to edge", "get an API key". When omitted, every page is listed.',
					),
				limit: z
					.number()
					.int()
					.min(1)
					.max(10)
					.default(4)
					.describe('Max documentation passages (page subsections) to return (1–10).'),
				max_chars: z
					.number()
					.int()
					.min(MIN_EXCERPT_CHARS)
					.max(MAX_EXCERPT_CHARS)
					.optional()
					.describe(
						`Max characters per passage excerpt (${MIN_EXCERPT_CHARS}–${MAX_EXCERPT_CHARS}, default ${DEFAULT_EXCERPT_CHARS}). Longer passages are cut with a link to the full page.`,
					),
			}),
			execute: async (args) => {
				try {
					const query = args.query?.trim()
					if (!query) return await getDocsIndex(deps.cfg.docsUrl)
					return await searchDocs(deps.cfg.docsUrl, query, {
						limit: args.limit ?? 4,
						maxChars: args.max_chars,
					})
				} catch (err) {
					// Both branches keep the origin as `cause` — a docs outage is a
					// fault worth capturing, not an expected condition.
					if (err instanceof DocsError) throw userErrorFrom(err.message, err)
					throw userErrorFrom(err instanceof Error ? err.message : String(err), err)
				}
			},
		})

		const skills = SKILL_NAMES.filter((name) => skillAllowed(name, deps.policy))
		add({
			name: 'get_skill',
			description:
				'Returns the SKILL.md for one extension task. Without a name, lists skills on this connection. ' +
				'The same files are available as skill:// resources. Free, with no key or network request.',
			parameters: z.object({
				name: z
					.enum(skills as [string, ...string[]])
					.optional()
					.describe('Name of the skill to read. Without a name, returns the available skills.'),
			}),
			execute: async (args) => {
				if (args?.name && !skills.includes(args.name)) throw new UserError('Unknown skill.')
				const text = args?.name ? skillText(args.name) : undefined
				return (
					text ??
					JSON.stringify({ skills: skillSummaries().filter(({ name }) => skills.includes(name)) }, null, 2)
				)
			},
		})

		add({
			name: 'localize_workflow',
			description:
				'Get the FREE local browser-extension localization workflow: prepare missing or stale ' +
				'_locales messages, translate with your own coding agent, apply validated translations ' +
				'and check placeholders, protected terms and listing risks. Returns commands and the ' +
				'JSON handoff contract. Static guidance only: no API key, network or Extenshi credits; ' +
				'translation uses your agent provider. Includes release availability and human review gates. ' +
				'Covers only the local _locales files: text stored on Extenshi (Pay offers, license terms, ' +
				'privacy policy, hosted pages, landing page) is listed in get_project_state `localization`.',
			parameters: z.object({}),
			execute: async () => renderLocalizeWorkflow(),
		})

		add({
			name: 'generate_icon_workflow',
			description:
				'Get the recommended FREE local workflow for creating a browser-extension icon: the ' +
				'agent draws the SVG itself, then `@extenshi/cli icon preview` renders an offline ' +
				'verification page (Chrome/Firefox/Edge toolbar mockups, palette switcher with contrast ' +
				'warnings, store-size matrix, PNG/ZIP export). Returns the icon design requirements ' +
				'(sizes, 16px legibility rules, light/dark survival) and exact commands. Static content: ' +
				'no API key, no network, no credits.',
			parameters: z.object({
				extension_name: z
					.string()
					.max(120)
					.optional()
					.describe('Extension display name to inline into the preview command (optional).'),
			}),
			execute: async (args) => renderIconWorkflow({ extensionName: args.extension_name }),
		})

		add({
			name: 'generate_welcome_page_workflow',
			description:
				'Get the design brief for a browser-extension welcome page — the page a user lands on ' +
				'right after installing. Returns the one action the page is built to drive (pin the extension, ' +
				'keep the new-tab change, use it on a site), exactly which illustrations to produce for ' +
				'that goal, how to capture and crop them, how to place numbered/arrow markers showing ' +
				'where to click, the limits enforced on save, and the block JSON format. Store screenshots ' +
				'Extenshi already hosts (from get_extension) can serve as illustrations. Static content: no ' +
				'API key, no network, no credits.',
			parameters: z.object({
				extension_name: z.string().max(120).optional().describe('Extension display name.'),
				goal: z
					.enum(['PIN_EXTENSION', 'NEW_TAB_OPT_IN', 'VISIT_SITE', 'CUSTOM'])
					.optional()
					.describe(
						'The single action the page drives. PIN_EXTENSION (default) fits ~90% of extensions; ' +
							'NEW_TAB_OPT_IN for new-tab replacements; VISIT_SITE when the extension injects a ' +
							'widget into a site.',
					),
				what_it_does: z
					.string()
					.max(1000)
					.optional()
					.describe('One or two sentences on what the extension actually does.'),
				target_site: z
					.string()
					.max(200)
					.optional()
					.describe('For VISIT_SITE: the site the extension injects into, e.g. youtube.com.'),
				store_screenshots: z
					.array(z.string().max(1000))
					.max(10)
					.optional()
					.describe(
						'Screenshot URLs from get_extension. Offered to the agent as ready-made illustration ' +
							'material that needs no upload.',
					),
				existing_steps: z
					.array(z.string().max(200))
					.max(10)
					.optional()
					.describe('Steps the author already wrote, so the brief adds visuals instead of rewriting.'),
				accent_color: z
					.string()
					.max(9)
					.optional()
					.describe("The page's accent colour as hex, so drawn illustrations match it."),
			}),
			execute: async (args) =>
				renderWelcomeWorkflow({
					extensionName: args.extension_name,
					goal: args.goal,
					whatItDoes: args.what_it_does,
					targetSite: args.target_site,
					storeScreenshots: args.store_screenshots,
					existingSteps: args.existing_steps,
					accentColor: args.accent_color,
				}),
		})

		add({
			name: 'generate_pin_guide',
			description:
				'Get the illustrated "pin the extension to the toolbar" steps for Chrome, Edge and Firefox as an ' +
				'offline kit for a welcome page bundled INSIDE the extension: SVGs with the extension icon and ' +
				'numbered markers drawn in, an HTML fragment that passes the extension CSP, captions in 11 ' +
				"languages as chrome.i18n messages, and an ES module that picks the user's browser and reads " +
				'whether the icon is already pinned (action.getUserSettings().isOnToolbar). The default `part` ' +
				'is a short overview with sizes; `html`, `messages`, `script` and `css` return the parts, ' +
				'narrowed by `browsers` / `locales`. `npx @extenshi/cli pin-guide` writes the same kit to ' +
				'disk. Static content: no API key, no network, no credits.',
			parameters: z.object({
				extension_name: z.string().max(120).describe('Extension display name, drawn into the menu rows.'),
				part: z
					.enum(PIN_GUIDE_PARTS)
					.optional()
					.describe('overview (default), html, messages, script or css.'),
				browsers: z
					.array(z.enum(['chrome', 'edge', 'firefox']))
					.max(3)
					.optional()
					.describe('Default: all three.'),
				locales: z
					.array(z.string().max(35))
					.max(11)
					.optional()
					.describe(
						'BCP 47 tags: en, es, pt-BR, fr, de, it, ru, ja, ko, zh-CN, ar. Default: all. English is ' +
							'added to any selection — it is the fallback text inside the HTML.',
					),
				theme: z
					.enum(['light', 'dark', 'auto'])
					.optional()
					.describe('light (default), dark, or auto — a light and a dark copy switched by CSS.'),
				icon_href: z
					.string()
					.max(200_000)
					.optional()
					.describe(
						'The icon as the page will load it: a path inside the extension package relative to the ' +
							'page (e.g. ../icons/icon-48.png), or a data:image/png|jpeg|webp|svg+xml;base64 URI. ' +
							'Remote URLs are refused — the page has to work offline.',
					),
				accent_color: z.string().max(9).optional().describe('Marker and highlight colour as hex.'),
				key_prefix: z
					.string()
					.max(40)
					.optional()
					.describe('Prefix of the chrome.i18n message names (default pinGuide).'),
			}),
			execute: async (args) => {
				try {
					return renderPinGuide({
						extensionName: args.extension_name,
						part: args.part,
						browsers: args.browsers,
						locales: args.locales,
						theme: args.theme,
						iconHref: args.icon_href,
						accentColor: args.accent_color,
						keyPrefix: args.key_prefix,
					})
				} catch (err) {
					// Authored input errors (unknown language, unsafe icon href) are
					// expected; anything else keeps its cause for error tracking.
					if (err instanceof PinGuideKitError) throw new UserError(err.message)
					throw userErrorFrom('Could not build the pin guide.', err)
				}
			},
		})

		add({
			name: 'generate_landing_page',
			description:
				'Generate a static landing page (homepage) for a browser extension as one self-contained HTML ' +
				'file: no JavaScript, escaped text, http(s)-only links (the support link may also be a mailto: ' +
				'address), and store buttons only for the store ' +
				'URLs given. Same generator as the cabinet Page generator, so a saved `page-generator` form ' +
				'from get_project_state maps field for field. Optional logo (inline SVG, validated and embedded ' +
				'as an image, or an image URL), screenshots and the canonical homepage URL for Open Graph and ' +
				'JSON-LD. Returns JSON {html, bytes, warnings, nextSteps}: warnings list input that was dropped ' +
				'or clamped; nextSteps cover hosting the file on HTTPS and registering the URL with ' +
				'upsert_hosted_page, which feeds HOMEPAGE_URL. Extenshi does not host the page. With schemaVersion 2 ' +
				'the page is built from sections, theme tokens, SEO and locales (see the field descriptions); the ' +
				'result adds problems [{path, severity, message, fix}] and localePages. Static content: ' +
				'no API key, no network, no credits.',
			parameters: z.object(LANDING_FORM_SHAPE),
			execute: async (args) => JSON.stringify(renderGenerateLandingPage(args)),
		})

		add({
			name: 'list_extension_templates',
			description:
				'Versioned extension starters by browser, framework, task and optional modules, with the minimum permissions for each shape. ' +
				'Popup (toolbar window), Side panel (docked beside the page), Page enhancer (runs on sites ' +
				'you list), In-page assistant (your own UI over any site). Types combine, and the required ' +
				'permissions are the union. Applies when choosing manifest permissions: it gives the minimum ' +
				'each shape needs (store review flags padded permissions). Also states the cross-browser ' +
				'rules (Chromium side_panel vs Firefox sidebar_action) and the rule that a manifest may not ' +
				'name a file the package lacks. ' +
				"FREE: no API key, no quota. A specific project's chosen types are in get_project_state.",
			parameters: z.object({
				...templateFilters,
				types: z
					.array(z.string())
					.optional()
					.describe('Type ids to include (popup, sidepanel, content, overlay); all four when omitted.'),
			}),
			execute: async (args) => renderExtensionTemplates(args.types, args),
		})
	}

	// ── Action tool (paid; key + LOCAL filesystem required; stdio only) ─────────
	if (caps.has('scan')) {
		add({
			name: 'scan_extension',
			description:
				'Run a pre-publish security scan on a local extension artifact (.zip/.crx/.xpi) and ' +
				'return the report. Uses one scan from your one-time free allowance (3 scans) or a ' +
				'purchased scan credit once that runs out. Streams live per-scanner progress.',
			parameters: z.object({
				artifact_path: z
					.string()
					.describe('Absolute or relative path to the built extension artifact (≤50 MB).'),
				// Optional association with a catalog listing — by numeric id OR store id.
				// Reuse the shared ref validators but override the descriptions: here the
				// ref is an optional ASSOCIATION for the scan, not a lookup key, so the
				// shared "from search_extensions results" wording would mislead an agent.
				extension_id: EXTENSION_REF_SHAPE.extension_id.describe(
					'Optional numeric catalog ID to associate this scan with a catalog listing.',
				),
				store_id: EXTENSION_REF_SHAPE.store_id.describe(
					'Optional: associate this scan with a catalog listing by its store id (the id in the ' +
						'store URL; add `store` for a Chrome/Edge id).',
				),
				store: EXTENSION_REF_SHAPE.store,
			}),
			execute: async (args, context) => {
				const apiKey = requireApiKey(context)
				// Resolve the optional catalog association BEFORE spending a scan credit,
				// so a mistyped store_id fails fast instead of after the scan runs.
				let extensionId: number | undefined
				try {
					extensionId = await resolveOptionalExtensionId(bff(context), args)
				} catch (err) {
					return readError(err, missingKeyMessage)
				}
				try {
					const report = await scanArtifact({
						artifactPath: args.artifact_path,
						apiKey,
						scanUrl: deps.cfg.scanUrl,
						extensionId: extensionId?.toString(),
						onProgress: (p) => {
							if (typeof p.total === 'number' && p.total > 0) {
								void context.reportProgress({ progress: p.completed ?? 0, total: p.total })
							}
						},
					})
					// The scan report goes out as-is (defanged + labelled as data: finding
					// text quotes the artifact's own code). It used to be passed through
					// shapeExtension — the catalog-DETAIL shaper — whose field list has
					// none of the report's keys, so every scan came back as
					// {"snapshots": []} after the credit was spent.
					return renderCatalogPayload(report)
				} catch (err) {
					// Keep the ScanError as `cause`: scanErrorMessage() renders 402/429
					// and a 500 alike, so only the origin's status still says which of
					// those is a fault worth capturing.
					if (err instanceof ScanError) throw userErrorFrom(scanErrorMessage(err, missingKeyMessage), err)
					throw err
				}
			},
		})
	}

	// ── Build map (local files; no key; stdio only) ───────────────────────────────
	const buildMap = deps.buildMap
	if (buildMap) {
		const stepParam = z
			.string()
			.min(1)
			.max(64)
			.describe('The build step id, as get_build_map lists them (iconConcepts, screenshots, listing, …).')
		const agentParam = z
			.string()
			.min(1)
			.max(60)
			.describe('Who works on the step, shown to the author on the map: a short label such as "icons agent".')
		const run = async (work: () => Promise<unknown>) => {
			try {
				return JSON.stringify(await work(), null, 2)
			} catch (error) {
				throw new UserError((error as Error).message)
			}
		}
		add({
			name: 'get_build_map',
			description:
				'The author’s build map of the extension project in projectDir (npx @extenshi/cli map): progress, what ' +
				'waits on the author (needsYou: one entry per step with the question, the options and their current ' +
				'values, where it is answered — answer: map, dojo or chat — the link, and the steps it holds up in blocks; ' +
				'put every entry to the author in the same reply, one question at a time, never as a list of step ids), ' +
				'the optional modules (modules: each on or off, source author, code, dojo or default, the steps it adds, ' +
				'the data that leaves the device and what changes for the stores; a default is not a recommendation), ' +
				'the steps that can start now (next, safe to run in parallel; a step of a module the author has not ' +
				'confirmed is locked with waitsOn), who works on ' +
				'what, every step with the task it is on, and the variants offered to the author with their answer ' +
				'(reviews: waiting, picked, or redo with what to change). skills lists the published agent skills with the ' +
				'instructions for the steps not done yet (steps: step id → skill names; index: name → what it teaches and ' +
				'the url of its SKILL.md): load a step’s skills before working on it. One map per project, shared by every agent and git ' +
				'worktree. The idea, the surfaces, the stores and the pricing model are answered on the map itself, in a ' +
				'project bound to Dojo too (answer: map; decide then only links the decision in Dojo). To continue after the ' +
				'author answers, pass since (the cursor of an earlier read) and waitSeconds: the call returns as soon as the ' +
				'author does something on the map, or when the time is up, with author {answered, cursor, answers}; step ' +
				'narrows it to one step. While the author’s map runs, the answer ' +
				'carries all project facts and the release the map runs (map); update, when present, says what to do ' +
				'because the map draws older or newer steps than this server knows, or a newer release is out. Otherwise ' +
				'facts is "files": the steps come from the project files on this computer, without scans, AI visibility ' +
				'checks and Dojo release readiness, and offer (first in the answer) says how offering the map to the author ' +
				'went {next, offered, declined, offers}, where offer.next is one sentence on the step that offer is at. ' +
				'Free; local files only.',
			parameters: z.object({
				projectDir: projectDirParam,
				since: z
					.string()
					.datetime()
					.optional()
					.describe(
						'Report what the author did on the map after this time: the cursor of an earlier get_build_map or report_build_step.',
					),
				waitSeconds: z
					.number()
					.min(1)
					.max(50)
					.optional()
					.describe('Wait up to this long for the author to act on the map before answering.'),
				step: stepParam
					.optional()
					.describe('With since or waitSeconds: only what the author did on this step.'),
			}),
			execute: async (args) => {
				const { projectDir, ...wait } = args
				return run(() => buildMap.getMap(projectDir, wait))
			},
		})
		add({
			name: 'show_build_map',
			description:
				'Show the author the build map in the conversation (clients that show MCP Apps, such as Claude, draw it ' +
				'inline; elsewhere the answer has the link to the author’s map). Pass `step` to open one step, such as the ' +
				'variants waiting on the author after request_build_review: the author picks one, asks for another round, ' +
				'marks their own tasks or skips a step right there, and get_build_map reads the answer. Call it when the ' +
				'author should look or choose; to read the map yourself use get_build_map, which draws nothing. Free; ' +
				'local files only.',
			parameters: z.object({ projectDir: projectDirParam, step: stepParam.optional() }),
			_meta: { ui: { resourceUri: BUILD_MAP_UI } },
			execute: async (args) => run(() => buildMap.showMap(args.projectDir, args.step)),
		})
		add({
			name: 'report_build_step',
			description:
				'Local package_extension and test_extension already journal results under build and matrix. Use get_build_map browserChecks before marking a task done. Partial, stale or missing checks leave coverage open. ' +
				'Report on a build map step as an agent. state: start (you are on it; the answer names the step’s skills, ' +
				'the published instructions to load before the work), progress (with progress 0–1), done ' +
				'(closes the current task, or `task`; `files` are hashed into the evidence journal as proof) or stop. The ' +
				'answer lists the step’s todos (each task, whose it is, closed or not) and current, the task it is on now. ' +
				'A step whose inputs are not done is refused while the author’s map runs. The author’s choice between variants is ' +
				'not closed by `done`: pass `choice` (the variant id the author picked in the chat) or `redo` (what to change, ' +
				'in the author’s words) to record the author’s answer. Never record a choice the author did not make. For a ' +
				'step the author answers on the map (idea, surfaces, browsers, pricing) pass `answer` to propose the value: ' +
				'what they said in the chat, or your recommendation; the step shows it filled in and counts once the ' +
				'author saves it there. Before a task the author marks themselves (the store declarations, an account, a ' +
				'form) pass `materials`: a note to them in their language and the files or pages they need to see to ' +
				'decide; the step shows them above its button. With `materials` and no `state`, nothing else is reported. ' +
				'When the author tells you in the chat that such a task is done (the store account exists, the form is made), ' +
				'pass `authorSaid` with their words: it closes on their word, drawn like their own mark. A task with nothing ' +
				'to do (no findings to fix) closes with `nothing` and the reason, shown as no work done. `start` on a step ' +
				'that spends the author’s credits or sends their files to Extenshi answers with `consent`: tell them what it ' +
				'sends and spends and get a yes before you run the tool. Files are looked for in projectDir first, then in ' +
				'the other checkouts of the project; when you work in a git worktree, set projectDir to it. ' +
				'Free; writes .extenshi/build-map.json in the project.',
			parameters: z.object({
				projectDir: projectDirParam,
				step: stepParam,
				agent: agentParam,
				state: z
					.enum(['start', 'progress', 'done', 'stop', 'keep'])
					.optional()
					.describe(
						'Default: done. keep: a done step that get_build_map lists under `changed` stands as it is (you redid the work, or the change does not touch it); say which in `note`.',
					),
				task: z
					.number()
					.int()
					.min(0)
					.optional()
					.describe('The task `done` closes, counted from 0 (default: the current one).'),
				progress: z
					.number()
					.min(0)
					.max(1)
					.optional()
					.describe('How far the current task is (state progress).'),
				claim: z
					.string()
					.max(280)
					.optional()
					.describe('What the closed task produced, in one line (default: the task).'),
				nothing: z
					.string()
					.min(1)
					.max(280)
					.optional()
					.describe(
						'With state done, instead of claim: the task had nothing to do, and why — what you looked at and what it showed.',
					),
				authorSaid: z
					.string()
					.min(1)
					.max(280)
					.optional()
					.describe(
						'The author’s own words from the chat that a task they mark themselves is done. Closes the current task (or `task`) on their word; never your own judgment, and not for the modules.',
					),
				note: z
					.string()
					.max(280)
					.optional()
					.describe('Short update on this step for the author, up to 280 characters.'),
				files: z
					.array(z.string().min(1))
					.max(20)
					.optional()
					.describe(
						'Files that show the task done, relative to projectDir: hashed, so the entry is checked.',
					),
				urls: z.array(z.string().url()).max(20).optional().describe('Pages that show the task done.'),
				choice: z
					.string()
					.min(1)
					.max(16)
					.optional()
					.describe('The variant id the author picked in the chat.'),
				redo: z
					.string()
					.min(1)
					.max(2000)
					.optional()
					.describe('What to change, in the author’s words: asks for another round.'),
				round: z
					.number()
					.int()
					.min(1)
					.optional()
					.describe('The round the author answered (refused if another one is open).'),
				answer: z
					.string()
					.min(1)
					.max(4000)
					.optional()
					.describe(
						'Propose the answer to a step the author answers on the map: idea (a text), surfaces or browsers (comma-separated ids), pricing (one-time, subscription or both).',
					),
				materials: z
					.object({
						note: z
							.string()
							.max(1000)
							.optional()
							.describe(
								'For the author, in the language they write in: what was done, what to look at, your recommendation.',
							),
						files: z
							.array(z.string().min(1))
							.max(12)
							.optional()
							.describe(
								'Project files for the author to open, relative to projectDir: .html, .md, .txt, .json, .csv or an image. A JSON list of { category, answer, reason, source } is drawn as a table (the store declarations).',
							),
						urls: z.array(z.string().url()).max(12).optional().describe('Public https pages for the author.'),
					})
					.optional()
					.describe(
						'What the author looks at on the step before a task of their own. Replaces what was left before; an empty object takes it off.',
					),
			}),
			execute: async (args) => {
				const { projectDir, ...input } = args
				return run(() => buildMap.reportStep(projectDir, input))
			},
		})
		add({
			name: 'set_build_module',
			description:
				'Record the author’s answer about an optional module of the build map: analytics, uninstall, feedback, ' +
				'i18n, monetization, onboarding, promo, research or ci, on or off (auto: back to what the code and Dojo ' +
				'suggest). Call it only with what the author said; the evidence journal keeps who switched what and when. ' +
				'The author then confirms the whole set on the map (the answer carries the link), and the steps of a ' +
				'module start after that. The answer has the module with the steps it adds, the data that leaves the ' +
				'device and what changes for the stores. Free; writes .extenshi/build-map.json in the project.',
			parameters: z.object({
				projectDir: projectDirParam,
				module: z
					.enum([
						'analytics',
						'uninstall',
						'feedback',
						'i18n',
						'monetization',
						'onboarding',
						'promo',
						'research',
						'ci',
					])
					.describe('The module, as get_build_map lists them under modules.'),
				value: z
					.enum(['on', 'off', 'auto'])
					.describe('on, off, or auto: back to what the code and Dojo suggest.'),
				agent: agentParam,
				note: z.string().max(280).optional().describe('Why, in the author’s words.'),
			}),
			execute: async (args) => {
				const { projectDir, ...input } = args
				return run(() => buildMap.setModule(projectDir, input))
			},
		})
		add({
			name: 'request_build_review',
			description:
				'Offer the author variants to choose from on the build map: icon concepts (iconConcepts), screenshots ' +
				'(screenshots) or listing copy (listing). Each variant is a preview page or image inside the project (an ' +
				'`npx @extenshi/cli icon preview` page fits icons) or an https address; `image` adds a thumbnail. A set of ' +
				'images is one variant: give the folder, or the screenshots.json that `extenshi screenshots` writes, as its ' +
				'preview, and the map draws the gallery (grouped by locale or folder, full size on click). With one variant ' +
				'the author approves it or says what to change. A preview page is served sandboxed and loads nothing but ' +
				'itself (inline script and style; images only as data: or blob:). The step ' +
				'waits on the author until they pick one or ask for another round. Returns the link to the step while the ' +
				'map runs: give it to the author, then read the answer with get_build_map. Free; local files only.',
			parameters: z.object({
				projectDir: projectDirParam,
				step: stepParam,
				agent: agentParam,
				variants: z
					.array(
						z.object({
							label: z.string().min(1).max(80),
							preview: z
								.string()
								.min(1)
								.describe(
									'A preview page or image inside the project, relative to projectDir, a folder of images or a screenshots.json there, or an https address.',
								),
							image: z.string().min(1).optional().describe('A thumbnail image for the map, like preview.'),
						}),
					)
					.min(1)
					.max(8)
					.describe(
						'Options for the author to review. Each needs a label and a preview. An image provides a thumbnail.',
					),
			}),
			execute: async (args) => {
				const { projectDir, ...input } = args
				return run(() => buildMap.requestReview(projectDir, input))
			},
		})
	}

	if (caps.has('publish')) {
		add({
			name: 'publish_extension',
			description:
				'Request one Dojo owner approval per store for the exact local package, account and materials. ' +
				'Without approval_ids the result is a proposal. get_approval shows its status. Matching approved IDs permit one dispatch. ' +
				'Requires project_id, an Extenshi developer key and local CLI 0.81.0+. Store credentials and files stay local. ' +
				'After a timeout check get_approval and run reconcile_store_submission in the release profile. ' +
				"Chrome uses the author's own service account (Chrome Web Store API V2), which updates existing items only. " +
				'The upload itself is local, but ' +
				'publishing is in an active testing phase: a quick Extenshi access check runs first (it identifies your ' +
				'account by EXTENSHI_API_KEY). Edge submissions are polled to a terminal status. For Firefox, ' +
				'listing_path turns the upload into a listed AMO submission with metadata: first-time add-on creation ' +
				'(requires the project decision), per-locale name/summary/description, categories, ' +
				'license, homepage, support email and URL, privacy policy, release and reviewer notes, reviewer source ' +
				'(source_path) and previews (screenshots_dir); the result lists each step. source_path without ' +
				'listing_path updates an existing AMO add-on: the version is created with release_notes and ' +
				'reviewer_notes, the source archive is uploaded to it, and the listing stays as it is. The artifact is not ' +
				'security-scanned by this tool (scanning is scan_extension).',
			parameters: z
				.object({
					artifact_path: z
						.string()
						.describe('Path to the packaged extension (.zip for Chrome/Edge, .xpi/.zip for Firefox).'),
					stores: z
						.array(z.enum(['chrome', 'firefox', 'edge']))
						.optional()
						.describe('Name each store explicitly for submission. Validation alone can check all stores.'),
					firefox_artifact_path: z
						.string()
						.optional()
						.describe('Separate Firefox artifact (.xpi); defaults to artifact_path.'),
					release_notes: z
						.string()
						.optional()
						.describe(
							"Firefox: the new version's public release notes on AMO (en-US; an AMO listing's own release notes " +
								'win). Edge: sent as the notes for certification, which only reviewers see, unless reviewer_notes ' +
								'is given. Chrome: not sent (the Chrome Web Store API has no such field).',
						),
					reviewer_notes: z
						.string()
						.optional()
						.describe(
							"Notes for store reviewers only, not shown publicly. Firefox: the version's AMO approval notes, at most " +
								"3,000 characters (an AMO listing's own reviewer notes win). Edge: the notes for certification, " +
								'in place of release_notes. Chrome: not sent.',
						),
					listing_path: z
						.string()
						.optional()
						.describe(
							'Firefox: AMO listing file (JSON with per-locale fields, or the AMO.md that generate-listing --store ' +
								'firefox writes, placeholders filled). Makes the Firefox submission a listed one with metadata: ' +
								'the add-on is created on first submission (see allow_new_addon) or its listing is edited, then ' +
								'privacy policy, release notes, reviewer notes, source and previews are applied.',
						),
					source_path: z
						.string()
						.optional()
						.describe(
							'Firefox: reviewer source archive (.zip/.tar.gz/.tgz/.tar.bz2), uploaded to the new version after ' +
								'it is created. With listing_path it is part of the listed submission. Without listing_path it ' +
								'updates an add-on that already exists on AMO: the version is created with release_notes and ' +
								'reviewer_notes, the archive is uploaded to it, and the listing is not read or changed.',
						),
					screenshots_dir: z
						.string()
						.optional()
						.describe(
							'Firefox: AMO previews in file-name order: a directory of .png/.jpg/.gif files, or the extenshi ' +
								'screenshots output directory (its firefox/<locale>/ set, default locale first). Needs listing_path.',
						),
					allow_new_addon: z
						.boolean()
						.optional()
						.describe(
							'Firefox: request creation of a NEW AMO add-on, whose id becomes permanent. The ' +
								"project's decided amo.addonId governs creation instead.",
						),
					addon_id: z
						.string()
						.max(255)
						.optional()
						.describe(
							'Firefox: the AMO add-on id ({GUID} or name@domain), stated explicitly. Needed with allow_new_addon ' +
								'to fill FIREFOX_ADDON_GUID when the environment has none.',
						),
					replace_screenshots: z
						.boolean()
						.optional()
						.describe('Firefox: replaces the previews of an existing AMO add-on with screenshots_dir.'),
					project_id: z
						.string()
						.uuid()
						.optional()
						.describe(
							'Dojo project id. Its owner-decided amo.addonId gates first-time AMO creation and has to equal FIREFOX_ADDON_GUID.',
						),
					extension_id: z
						.number()
						.optional()
						.describe('Legacy field. Access is checked against the exact store ID.'),
					chrome_publish_type: z
						.enum(['default', 'staged'])
						.optional()
						.describe('Chrome only. Staged holds approved releases in the dashboard.'),
					chrome_rollout_percent: z
						.number()
						.int()
						.min(1)
						.max(100)
						.optional()
						.describe('Initial Chrome rollout percentage. Defaults to the current dashboard setting.'),
					approval_ids: z
						.object({
							chrome: z.string().uuid().optional(),
							firefox: z.string().uuid().optional(),
							edge: z.string().uuid().optional(),
						})
						.strict()
						.optional()
						.describe('One Dojo approvalId per selected store for dispatch. Absent for proposals.'),
					validate_only: z
						.boolean()
						.optional()
						.describe('Only check which store credentials are configured and valid; publish nothing.'),
				})
				.strict(),
			execute: async (args, context) => {
				try {
					if (args.validate_only) {
						const checks = await validateStoreCredentials(args.stores)
						return JSON.stringify({ checks }, null, 2)
					}

					if (!args.project_id || !args.stores?.length || new Set(args.stores).size !== args.stores.length)
						throw new UserError(
							'Publishing requires project_id and an explicit list of distinct stores. Use validate_only for a credential check.',
						)
					if (
						args.approval_ids &&
						(Object.keys(args.approval_ids).length !== args.stores.length ||
							args.stores.some((store) => !args.approval_ids?.[store]))
					)
						throw new UserError(
							'Supply one approval ID for each selected store or omit approval_ids to request permission.',
						)
					if (
						(args.chrome_publish_type || args.chrome_rollout_percent !== undefined) &&
						!args.stores.includes('chrome')
					)
						throw new UserError('Chrome distribution settings require chrome in stores.')
					const apiKey = deps.getApiKey?.(context)
					if (!apiKey) throw new UserError('An Extenshi developer key is required to request owner approval.')
					const creds = storeCredentialsFor(args.addon_id, process.env, args.stores)
					let firefoxListing: PublishArgs['firefoxListing']
					if (args.screenshots_dir && !args.listing_path)
						throw new UserError('screenshots_dir needs listing_path, the AMO listing the previews belong to.')
					if (args.source_path && !args.listing_path) {
						// Version-only upload to an existing add-on with the reviewer
						// source attached; the listing is not read or changed.
						firefoxListing = { sourcePath: args.source_path }
					} else if (args.listing_path) {
						let decision: { status: string; value: unknown } | null = null
						if (args.project_id) {
							const view = (await bff(context).getDecisions({ projectId: args.project_id })) as {
								decisions?: Array<{ key: string; status: string; value: unknown }>
							}
							decision = view.decisions?.find((d) => d.key === 'amo.addonId') ?? null
						}
						firefoxListing = {
							listingPath: args.listing_path,
							sourcePath: args.source_path,
							screenshotsDir: args.screenshots_dir,
							replaceScreenshots: args.replace_screenshots,
							allowCreate: amoCreateAllowed({
								addonGuid: creds.firefox?.addonGuid ?? '',
								allowNewAddon: args.allow_new_addon,
								addonId: args.addon_id,
								projectId: args.project_id,
								decision,
							}),
						}
					}

					void context.reportProgress({ progress: 0, total: 1 })
					const result = await publishArtifact(
						{
							artifactPath: args.artifact_path,
							chromePublishType: args.chrome_publish_type,
							chromeRolloutPercent: args.chrome_rollout_percent,
							stores: args.stores,
							firefoxArtifactPath: args.firefox_artifact_path,
							releaseNotes: args.release_notes,
							reviewerNotes: args.reviewer_notes,
							firefoxListing,
						},
						{
							client: bff(context),
							testing: deps.testing ?? localTesting(process.cwd()),
							projectId: args.project_id,
							apiKey,
							bffUrl: deps.cfg.bffUrl,
							credentials: creds,
							approvalIds: args.approval_ids,
						},
					)
					void context.reportProgress({ progress: 1, total: 1 })
					return JSON.stringify(result, null, 2)
				} catch (err) {
					if (err instanceof PublishSetupError) throw new UserError(err.message)
					throw err
				}
			},
		})
	}
}
