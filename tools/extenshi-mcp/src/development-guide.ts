/** Developer lifecycle reference shared by local and hosted MCP transports.
 * Tool inventory comes from registration, so it describes this server instance.
 * Cabinet services are a directory, not a claim about the caller's entitlements.
 *
 * Written as reference material (process descriptions, requirements, related
 * tools), not as directives: every entry reads the same to a developer as to
 * any client that renders it.
 *
 * Token frugality: the default response is a compact overview plus a table of
 * contents; full sections are returned only when requested via `sections`.
 */
export interface GuideTool {
	name: string
	description: string
	annotations: {
		readOnlyHint?: boolean
		destructiveHint?: boolean
	}
}

const docs = (page: string) => `https://docs.extenshi.io/developers/${page}`
const toolPage = (key: string) => `https://dojo.extenshi.io/tools/${key}`

export const DEVELOPMENT_GUIDE_URL = docs('development-workflow')

export const DEVELOPMENT_SERVICES = [
	{
		id: 'documentation',
		purpose: 'Capabilities, extension shapes, exact CLI commands and reusable skill packages.',
		tools: ['get_development_guide', 'search_docs', 'get_skill', 'list_extension_templates'],
		access: 'Free reference; no API key. Hosted transport still requires connector sign-in.',
		urls: [docs('mcp'), DEVELOPMENT_GUIDE_URL, docs('agent-skills')],
	},
	{
		id: 'account',
		purpose:
			'Sign-in, API keys for local tools, credit-pool balances ahead of paid work and where a proposed change (a pending_approval response) stands.',
		tools: ['get_credit_balance', 'connection_diagnostics', 'get_approval'],
		access:
			'Balance lookup and get_approval are free and require identity; get_approval reads only the signed-in account’s own proposals. Catalog reads and scans use credit pools.',
		urls: [docs('scan-credits'), 'https://dojo.extenshi.io/api-keys', 'https://dojo.extenshi.io/billing'],
	},
	{
		id: 'research',
		purpose: 'Demand, competitors, user complaints, permissions and existing security findings.',
		tools: [
			'search_extensions',
			'get_extension',
			'get_reviews',
			'get_security',
			'get_risk_by_store_ids',
			'market_overview',
			'plan_extension_mvp',
		],
		access:
			'Catalog reads require identity. Budget one credit per search, detail, review page or batch of up to 40 risks, three for security and two for a filtered overview or three catalog-wide. Chrome provides aggregates. Local MVP planning is free.',
		urls: [docs('mcp'), 'https://catalog.extenshi.io'],
	},
	{
		id: 'projects',
		purpose:
			'Existing projects: selected browser types, manifests, repository binding, saved tool state, hosted URLs and starter files.',
		tools: [
			'list_my_projects',
			'create_project',
			'get_project_state',
			'get_project_scaffold',
			'get_decisions',
			'propose_decision',
			'set_store_listing',
			'get_project_workspace',
			'import_manifest',
			'diff_project_state',
			'apply_project_patch',
			'record_project_evidence',
			'create_ci_ingest_secret',
			'upsert_hosted_page',
			'verify_hosted_artifact',
			'remove_hosted_page',
			'list_hosted_pages',
			'get_release_readiness',
			'get_build_map',
			'show_build_map',
			'report_build_step',
			'set_build_module',
			'request_build_review',
		],
		access:
			'The build map tools (get_build_map, show_build_map, report_build_step, set_build_module, request_build_review) exist on the local stdio server only, are free and need no key: they read and write .extenshi/build-map.json of the project directory (guide section buildMap). Own-project MCP reads are free and require identity. Projects are created in the cabinet or with create_project (idempotent, project.write). Owner decisions (AMO add-on id, license, seller identity, pricing, targets) are proposed by agents and decided only by the owner in the cabinet; release readiness reports undecided ones as blockers. Repository metadata, source/built manifests and scope synchronize through typed revisioned patches. project.write, evidence.write and hosted.write require explicit OAuth consent. Repository metadata does not grant GitHub access. CI evidence (source=ci) is written only by the verified ingest endpoint, which authenticates with a secret from create_ci_ingest_secret. Automated release-readiness access requires a Pro project.',
		urls: [
			DEVELOPMENT_GUIDE_URL,
			'https://dojo.extenshi.io/projects',
			'https://dojo.extenshi.io/integrations',
		],
	},
	{
		id: 'manifest',
		purpose: 'Minimum permissions, target browsers and manifest entries, with every referenced file present.',
		tools: [
			'list_extension_templates',
			'get_project_state',
			'get_project_scaffold',
			'plan_extension_modules',
			'apply_extension_modules',
		],
		access:
			'Free template reference by browser, framework, task and optional modules (localization, feedback, sync, subscription). Subscription is an offline mock. Project reads require identity. With preview=true the scaffold lists module setup, paths, permissions and a sample test. Existing MV3 projects use plan_extension_modules and apply_extension_modules in local develop or all. Review the diff before confirming the single-use plan. The cabinet also has a manifest editor.',
		urls: [docs('manifest-generator'), toolPage('manifest-generator')],
	},
	{
		id: 'localization',
		purpose:
			'Translation of the extension’s own messages (local _locales files) and of the text stored on Extenshi: Pay offers, license terms, privacy policy, hosted pages and the landing page.',
		tools: [
			'localize_workflow',
			'get_project_state',
			'get_pay_offer_translations',
			'set_pay_offer_translations',
			'get_legal_translations',
			'set_legal_translations',
			'get_page_translations',
			'set_page_translations',
		],
		access:
			"localize_workflow is a free static reference for the local _locales files only; local CLI validation requires no key or Extenshi credits, and translation uses the developer's own provider. Text stored on Extenshi is listed in get_project_state `localization`: every surface with missing and outdated counts per language and fixWith (its read and write tool); Pay surfaces need pay.read. Offer `features` are entitlement keys and stay untranslated.",
		urls: [docs('localization')],
	},
	{
		id: 'icons',
		purpose: 'SVG icon design, toolbar-size preview and store-asset export with the local CLI.',
		tools: ['generate_icon_workflow'],
		access:
			'Free. Drawing, browser preview and file export happen locally; the cabinet offers its own icon generator subject to availability and credits.',
		urls: [docs('icon-generator'), toolPage('icon-generator')],
	},
	{
		id: 'privacy',
		purpose:
			'A policy that reflects actual data practices: generated and exported, or hosted with version history.',
		tools: [
			'list_privacy_policy_versions',
			'get_privacy_policy_version',
			'update_privacy_policy_with_ai',
			'publish_privacy_policy',
			'get_legal_translations',
			'set_legal_translations',
		],
		access:
			'Hosted policy tools require an owned Pro project. Version reads spend no credit; AI updates have a per-project daily limit. publish_privacy_policy changes the live page. The browser generator supports export. The English policy (and Pay license terms) is the binding text at the base URL; translated copies for the project’s languages live at <url>/<locale> with a notice linking to the English original — Extenshi translates its template text, the developer translates edited sections and free-text answers with get_legal_translations / set_legal_translations.',
		urls: [docs('privacy-policy-generator'), docs('data-declaration'), toolPage('privacy-policy-generator')],
	},
	{
		id: 'onboarding',
		purpose:
			'Welcome page, pin guide, install instructions, feedback form and uninstall survey, with verified URLs wired into the extension.',
		tools: [
			'generate_welcome_page_workflow',
			'generate_pin_guide',
			'get_project_state',
			'get_install_instructions',
			'publish_install_instructions',
			'unpublish_install_instructions',
			'get_page_translations',
			'set_page_translations',
			'list_uninstall_forms',
			'get_uninstall_form',
			'create_uninstall_form',
			'update_uninstall_form',
			'get_uninstall_offer',
			'update_uninstall_offer',
			'preview_uninstall_form',
			'list_uninstall_responses',
			'list_feedback_forms',
			'get_feedback_form',
			'create_feedback_form',
			'update_feedback_form',
			'preview_feedback_form',
			'list_feedback_responses',
			'find_brand_mentions',
		],
		access:
			'Free welcome-page specification and pin guide kit (generate_pin_guide: offline SVG, CSP-safe HTML and chrome.i18n captions in 11 languages for a welcome page bundled in the extension). Editing, hosting and responses live in the cabinet where enabled; account/project limits apply. MCP returns specifications and saved state, and publishes the install instructions page (free; hosted.write) — the welcome page is edited in the cabinet. An uninstall survey is created in the cabinet or over MCP (create_uninstall_form with dryRun and an idempotencyKey; hosted.write; the same per-project limit as the cabinet), then read, previewed and changed over MCP (list/get/preview_uninstall_form; update_uninstall_form with dryRun, expectedUpdatedAt and an idempotencyKey; hosted.write), keeping its URL and responses; each creation and change is listed for the owner in Dojo. Its answers are read with list_uninstall_responses (project.read): newest first, filtered by version and date, with counts by reason and version and the uninstalls that reached the page; the email a person left is returned to an API key only. The feedback form (feedback.extenshi.io) is the same engine for users who still have the extension: it is created in the cabinet or with create_feedback_form (hosted.write, same limit as the cabinet), opened from Options, the popup ("Doesn’t work on this site?" with `?cat=site_not_working#site=<hostname>`: the site goes in the URL fragment, which is never sent to a server, so it is transmitted only when the person presses Send; `?site=` still works for released extensions), the trial-ended screen or a rating nudge, reads only the parameters v, src, cat, browser, lang and site, and is read, previewed, changed (update_feedback_form, hosted.write) and its answers listed (list_feedback_responses, filters by category, source, version and date) over MCP; its link is FEEDBACK_FORM_URL in the integration config, and REVIEW_URLS holds the review pages of the published store listings. While get_project_state lists FEEDBACK_FORM_URL in integration.unwired the project has no form: offer one to the author (they create it in the cabinet; never invent the URL), then wire the openSnippet from get_feedback_form into Options and the popup. After a rename, find_brand_mentions lists every hosted field still holding the old name and the tool that fixes it; get_project_state reports the same on its own in `staleNames`: the project keeps every name it took (Dojo settings, import_manifest), so earlier names are searched without being asked for. The hosted uninstall form, welcome page and install instructions open in the user’s browser language (the generated snippets pass chrome.i18n.getUILanguage() as `hl`) when the project offers it, otherwise in the project’s own language: built-in text is translated by Extenshi (en + 10 languages); the developer’s own text is translated per field with get_page_translations / set_page_translations (identity; hosted.write to save).',
		urls: [
			DEVELOPMENT_GUIDE_URL,
			docs('pin-guide'),
			docs('install-instructions'),
			docs('uninstall-feedback'),
			docs('feedback-form'),
			toolPage('onboarding-page'),
			toolPage('instruction-generator'),
			toolPage('install-instructions'),
			toolPage('uninstall-feedback'),
			toolPage('feedback-form'),
		],
	},
	{
		id: 'listing-and-marketing',
		purpose: 'Listing copy, screenshots, landing page, support links and AI discovery assets.',
		tools: [
			'generate_landing_page',
			'draft_landing_page',
			'preview_landing_page',
			'publish_landing_page',
			'get_landing_page',
			'list_landing_page_versions',
			'rollback_landing_page',
			'unpublish_landing_page',
			'get_custom_domain',
			'set_custom_domain',
			'verify_custom_domain',
			'remove_custom_domain',
			'upload_project_media',
			'upsert_hosted_page',
			'get_custom_html',
			'upload_custom_html',
			'publish_custom_homepage',
			'publish_custom_welcome_page',
			'restore_page_builder',
		],
		access:
			"The landing-page generator is free and offline: it returns static HTML (CLI: extenshi page generate). Schema v2 (schemaVersion 2) makes it a full homepage: ordered sections (hero, about, features, screenshots, how-it-works, pricing bound to Pay offers by SKU, FAQ with FAQPage JSON-LD, attributed testimonials only, store badges, changelog, links), theme tokens from allowlists, SEO/OG fields, per-locale pages with hreflang, and llms.txt — all declarative, no HTML or JS. draft_landing_page (project.read; CLI: extenshi page draft) builds a v2 form from project state and lists what it could not fill; preview_landing_page (CLI: extenshi page preview) validates and renders exactly what publish would serve, with a path and fix per problem. The same page can be hosted by Extenshi at page.extenshi.io/{code} with publish_landing_page (identity and hosted.write; CLI: extenshi page publish), which also registers it as the project homepage; every publish is a version (list_landing_page_versions / rollback_landing_page; CLI: extenshi page versions / rollback). A custom domain (Pro, one per project; set/verify/get/remove_custom_domain, CLI: extenshi domain add|verify|status|remove) serves the homepage at the domain root after a TXT ownership check and an HTTPS certificate, and switches its canonical and HOMEPAGE_URL; ownership is re-checked every 6 hours and a domain that loses its TXT record is suspended; images there are store screenshots, Dojo uploads or files uploaded with upload_project_media (hosted.write; CLI: extenshi media upload, or page publish --upload-local) to the project's public media store. Store screenshots per locale come from CLI extenshi screenshots and listing artwork from CLI extenshi icon store-assets (formats and sizes: guide section storeMedia). A page hosted elsewhere on HTTPS is registered with upsert_hosted_page (CLI: extenshi page register). The registered homepage feeds HOMEPAGE_URL. Listing copy and store-risk review are covered by CLI generate-listing / review-risk and cabinet tools where enabled. MCP has no listing or SEO execution tool.",
		urls: [
			docs('cli'),
			docs('ai-visibility'),
			docs('store-policies'),
			toolPage('page-generator'),
			toolPage('seo-optimizer'),
			toolPage('ai-visibility'),
		],
	},
	{
		id: 'verification-and-ci',
		purpose:
			'Reproducible per-browser packages, installed smoke tests of the exact package in Chromium, Edge and Firefox, store-risk review, final package scan, and release evidence recorded from those results.',
		tools: [
			'preview_extension',
			'get_test_environment',
			'package_extension',
			'test_extension',
			'generate_regression_tests',
			'get_regression_history',
			'reproduce_release_regression',
			'propose_regression_fix',
			'verify_listing_claims',
			'start_extension_session',
			'inspect_extension',
			'interact_extension',
			'reload_extension',
			'assert_extension',
			'capture_extension',
			'get_extension_logs',
			'get_extension_diagnostics',
			'diagnose_extension_theme',
			'set_extension_overrides',
			'stop_extension_session',
			'scan_extension',
			'record_project_evidence',
			'get_release_readiness',
			'get_browser_matrix',
		],
		access:
			'Use get_browser_matrix for GitHub Actions coverage, audience-based recommendations, matching API advisories and report links. Recommendations describe the next run. Check actual versions for coverage. Compare package hashes, run IDs and ages. Local runs cannot attest CI. Never request the ingest secret in chat. ' +
			'On local develop or all, preview_extension opens a trusted unpacked build in a temporary window with sample tabs, selection and storage. Gallery keeps screenshots local by default. Share views lets the author select PNGs and confirm a temporary link locally with a developer key. Recipients can browse the screenshots. The author can choose a published landing page, an enabled feedback form for this version or a Build Map review visible to agents. Verified authors can also submit the selected views for independent review before publication on a catalog card. Manage or revoke active links in the window. With CLI 0.84.0+, use artifactPath for a Chrome package manifest or a ZIP with sha256. Run ZIP opens a clean network-enabled Chromium profile after local confirmation. No preview mode counts toward the browser matrix. ' +
			'Local stdio with the develop or all profile and @extenshi/cli/testing: check get_test_environment, package a built directory with package_extension, then test_extension in smoke or run mode. Use generate_regression_tests to draft checks from author-supplied complaints or version-filtered forms, review the draft, then run it separately. For a confirmed release regression, propose_regression_fix can test exact edits across up to five files using fragments from a trusted earlier GitHub commit. Prefer edits over a whole-file restore to preserve unrelated changes. For new code show patches first, obtain permission for local execution and sharing replacement text with Dojo, and leave EXTENSHI_MCP_REPAIR_PATCHES to the owner. Never include secrets. For bundled projects, get explicit permission before running npm run build. Use build with edits or authorized patches under src/ and both trusted source directories configured by the owner. Only the owner can authorize the draft PR in Dojo. Reuse the same scenarioPath after a fix and inspect get_regression_history for comparable observations. Use verify_listing_claims to compare listing promises with the manifest, review-risk checks and scoped browser behavior before editing store copy. For a Chromium or Edge browser theme, use diagnose_extension_theme to compare declared and resolved colors and check contrast. Firefox defaults to one read-only popup or options tab. Use start_extension_session, inspect_extension, assert_extension and stop_extension_session. When the operator enables Firefox BiDi, interact_extension supports switching tabs with open, clicking, filling plain text and selecting an option by index. For a test page, use openSite with an alias from testPages. Inspect again to get current same-origin frame IDs and their parentId. For live Chromium or Edge inspection, use start_extension_session, inspect_extension and get_extension_logs. Use get_extension_diagnostics for load checks, the temporary profile, observed HTTP requests and operator-approved settings. Use assert_extension for a live check. The operator can separately enable interact_extension and reload_extension for local actions and capture_extension for sharing a tab image. With explicit operator approval in Chromium, use set_extension_overrides for temporary test settings and request failures, then reset. For a trusted directory built with an @extenshi/cli/reload plugin, opt into autoReload at session start and inspect again for fresh IDs after each build. Finish with stop_extension_session. Browser runs execute the extension on this machine and may access the network. The hosted connector cannot run them. ' +
			'Local CLI, free: `extenshi package <dir> --browser chrome,edge,firefox` writes byte-reproducible zips plus extenshi-packages.json (sha256 per browser; refuses a placeholder Firefox add-on ID; --fix-war expands wildcard web_accessible_resources). `extenshi test smoke <zip|extenshi-packages.json> --browser chromium|edge|firefox --json` installs that exact zip and checks service worker/background start, manifest errors and console errors on popup/options pages (Playwright for Chromium/Edge, Firefox over RDP). Use --site to check isolated JS in Firefox. CLI 0.78+ also compares MAIN sources with package files and checks for matching extension CSS rules. Review skipped checks individually. `extenshi test run <zip|extenshi-packages.json> --browser chromium|edge|firefox [--scenario <file>] --json` runs the scenarios of extenshi.tests.json against that exact zip and prints one extenshi.test-cell result (Firefox supports extension, fixture and HTTPS pages with waits and checks for text, controls, rendering, manifest and extension console errors. CLI 0.77 adds click, clickControl, plain type, single select by index and same-origin frame steps with MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1. MCP 0.57 also requires EXTENSHI_MCP_INTERACT=1). `extenshi test scenarios draft <package>` presses up to 6 labelled controls per extension page, writes the control inventory to .extenshi/recon.json and evidence-quoted scenarios to extenshi.tests.draft.json; `extenshi test scenarios prompt <package>` prints a brief from which a coding agent writes extenshi.tests.agent.json plus extenshi.tests.agent.md with a mandatory "Not checked and why" section; `extenshi test scenarios migrate` turns a scenes.json into extenshi.tests.json. Drafted and agent-written scenarios run as not written by the author (evidence required, no eval or init, destructive-looking controls refused) until the author copies them into extenshi.tests.json. `--evidence` on scan, review-risk, generate-listing, test smoke and screenshots records scan / permissions / listing (per locale) / installed / screenshots (per locale and store) evidence for the project bound with `extenshi project bind` (advisory listing findings stay passed and are listed in the evidence summary); release prepare accepts extenshi-packages.json. Scan requires an API key and spends 1 scan credit. CI: the scaffold writes .github/workflows/extenshi-verify.yml and extenshi-evidence.yml; the owner configures the repository secret outside chat. CLI 0.92+ runs test matrix daily and the follow-up sends compact results with evidence ingest --matrix.',
		urls: [docs('cli'), docs('cli-github-actions'), docs('store-policies')],
	},
	{
		id: 'publishing',
		purpose:
			'Store credential validation, submission of the exact tested package to Chrome Web Store, Firefox Add-ons and/or Edge Add-ons, and verification of review status and the public listing.',
		tools: [
			'prepare_store_submission',
			'get_store_release_status',
			'monitor_release',
			'reconcile_store_submission',
			'manage_store_rollout',
			'publish_extension',
		],
		access:
			'Local MCP checks publishing access and preflight, then needs one Dojo owner approval per store. Call publish_extension without approval_ids first, check get_approval, and supply the matching IDs only for dispatch. After a timeout, run reconcile_store_submission with that approvalId. Use manage_store_rollout for one separately approved Chrome step. For auto, keep the local client running with the step approvalId. Use monitor to inspect the gate and stop to withdraw before dispatch. Use monitor_release to compare equal windows around the first public store observation. Check version coverage before attributing reports. Store registration, disclosures and review are separate steps. Upload success alone does not establish a live release. ' +
			'CLI: extenshi publish --stores chrome,edge,firefox (comma-separated; a subset also works, e.g. --stores firefox,edge) submits to every named store from the tested artifact. ' +
			'Firefox/AMO adds requirements the other stores do not have: browser_specific_settings.gecko.id is required to sign a Manifest V3 add-on and should be treated as permanent once first published; ' +
			'new add-ons submitted since 2025-11-03 must declare browser_specific_settings.gecko.data_collection_permissions; minified/bundled/transpiled code needs a source-code submission with reproducible build instructions (extenshi amo-source generates the archive and BUILD.md); and `web-ext lint` should report 0 errors before submission. ' +
			"Microsoft Edge Add-ons: a NEW extension's first submission must be created by hand in Partner Center — the REST API (publisher/src/services/edge.ts) only uploads a package and publishes an EXISTING submission, it cannot create one.",
		urls: [
			docs('cli'),
			docs('publish-to-chrome-web-store'),
			docs('publish-to-edge-add-ons'),
			docs('publish-to-firefox-add-ons'),
			toolPage('publish'),
		],
	},
	{
		id: 'maintenance',
		purpose:
			'Listing claims, finding responses, reviews and uninstall feedback, policy updates and ongoing releases.',
		tools: [
			'get_reviews',
			'get_security',
			'get_project_state',
			'list_uninstall_responses',
			'list_feedback_responses',
		],
		access:
			'Catalog reads are metered. Ownership, declarations, responses, badges and feedback management live in the cabinet and depend on account access.',
		urls: [
			docs('claim-your-extension'),
			docs('respond-to-findings'),
			docs('security-badge'),
			docs('uninstall-feedback'),
			docs('data-declaration'),
		],
	},
	{
		id: 'monetization',
		purpose:
			'Optional paid-feature integration: seller setup, offers, checkout, signed entitlements and purchase verification.',
		tools: [
			'list_pay_apps',
			'create_pay_app',
			'get_pay_app',
			'get_pay_readiness',
			'get_pay_payment_evidence',
			'link_pay_app',
			'unlink_pay_app',
			'archive_pay_app',
			'export_pay_data',
			'get_pay_seller',
			'connect_pay_seller',
			'refresh_pay_seller',
			'set_pay_seller_profile',
			'upsert_pay_offer',
			'archive_pay_offer',
			'get_pay_offer_translations',
			'set_pay_offer_translations',
			'set_pay_enabled',
			'set_pay_trial',
			'rotate_pay_key',
			'get_license_terms_questionnaire',
			'draft_license_terms',
			'get_license_terms',
			'save_license_terms_draft',
			'request_license_terms_publication',
			'publish_license_terms',
			'verify_license_terms_live',
			'rollback_license_terms',
		],
		access:
			'Extenshi Pay is in beta. Authors can prepare the integration. Seller agreement acceptance and live payments are currently unavailable to third-party developers. Pay applications work independently of development projects. Explicit pay.read/pay.write permission is required; older connections and API keys have no Pay grant. The exceptions are get_license_terms_questionnaire and draft_license_terms: they need only project read access because they return the questions and an unsaved draft built from the answers in the call, not saved answers or Pay state. The saved terms are read with get_license_terms (pay.read) and saved with save_license_terms_draft (pay.write); the seller identity answers stay the owner’s. Publication goes through the owner: request_license_terms_publication returns an approval link, and the owner’s approval can also decide seller.terms. Only a developer key with the separate pay.legal.publish permission publishes directly (publish_license_terms, not on the hosted connector). verify_license_terms_live checks the page, the paywall links and the seller.terms decision; rollback_license_terms brings an earlier version back the same two ways. Readiness (get_pay_readiness) and the actual SDK distribution determine whether integration is possible. The author completes Stripe KYC in the browser. Registration does not prove production deployment or npm publication.',
		urls: [docs('pay-sdk'), 'https://dojo.extenshi.io/payments'],
	},
	{
		id: 'settings-storage',
		purpose:
			'Optional settings storage: @extenshi/storage keeps one record per key in chrome.storage on the device. Buyers of a license sold through Extenshi Pay can also turn on a cloud backup that restores their settings after a reinstall or in another browser.',
		tools: [],
		access:
			'An npm package with no MCP tools; local storage needs no account. Cloud backup ships in @extenshi/storage 0.2.0 with @extenshi/pay 0.11.0, so check `npm view @extenshi/storage version` before offering it. It also needs a Pay application whose owner turned backup on in Dojo.',
		urls: [docs('storage-sdk')],
	},
] as const

/**
 * The development lifecycle as a process description. `actions` describes what
 * the stage consists of; `relatedTools` is a factual list of the tools that
 * cover it (not an instruction to call them); `doneWhen` is the exit criterion.
 */
const WORKFLOW = [
	{
		id: 'scope',
		actions:
			'Stage 1 — Scope: the user problem, target sites and browsers, MVP, permissions/data needs, acceptance criteria, distribution and optional monetization are written down. Deferred features stay out of release promises.',
		relatedTools: ['get_development_guide', 'search_docs'],
		doneWhen:
			'A written scope and acceptance checklist cover implementation, testing, assets, release and maintenance.',
	},
	{
		id: 'research',
		actions:
			'Stage 2 — Research (optional): demand, competitors, user complaints and security findings for a small relevant set of existing extensions; gaps and constraints are recorded. Catalog reads are metered, so the credit balance matters here.',
		relatedTools: [
			'get_credit_balance',
			'plan_extension_mvp',
			'search_extensions',
			'market_overview',
			'get_extension',
			'get_reviews',
			'get_security',
			'get_risk_by_store_ids',
		],
		doneWhen:
			'The chosen feature and supported surfaces have evidence; skipped research is recorded as skipped with a reason.',
	},
	{
		id: 'project-and-repository',
		actions:
			'Stage 3 — Project and repository: an existing dojo project and its bound repository are reused. Without a project, one is created in dojo where available, or work continues locally with integration recorded as pending. A Git remote (GitHub preferred) exists before substantial implementation.',
		relatedTools: ['list_my_projects', 'get_project_state'],
		doneWhen:
			'Project ID (or explicit pending status), repository URL, branch, README, build commands and release checklist are recorded.',
	},
	{
		id: 'architecture-and-scaffold',
		actions:
			'Stage 4 — Architecture and scaffold: extension types, minimum permissions and browser-specific files are chosen. A new project gets one scaffold per browser in separate outputs; an existing repository keeps its code. Tool states are read only for the keys the extension needs. get_project_state returns integration.file, the content for integration.path, and integration.unwired, which lists what is still unconnected; the repository changes only when the author asks for them.',
		relatedTools: ['list_extension_templates', 'get_project_scaffold', 'get_project_state'],
		doneWhen:
			'Each manifest references real packaged files; browser variants and the project integration contract are preserved.',
	},
	{
		id: 'implementation',
		actions:
			'Stage 5 — Implementation: the MVP, accessible popup/options, settings storage (@extenshi/storage) and error handling, tested on the actual target sites and across the extension lifecycle, including service-worker restart and permission denial. Localization covers message translation, structural validation and manual language/RTL review. Payments or user accounts depend on a verified supported integration with its prerequisites complete.',
		relatedTools: ['localize_workflow'],
		doneWhen:
			'Acceptance criteria pass on real target surfaces; optional integrations have end-to-end evidence or remain explicit blockers.',
	},
	{
		id: 'assets-and-hosted-pages',
		actions:
			"Stage 6 — Assets and hosted pages: icon, welcome page, screenshots, pin/install instructions, privacy policy, uninstall feedback, support and landing URLs. A landing page is generated as static HTML and either hosted by Extenshi (page.extenshi.io, or the project's custom domain root) or on any HTTPS origin; it is registered as the project homepage, which sets HOMEPAGE_URL. The homepage is drafted from project state (draft_landing_page), checked with preview_landing_page, published as a version and can be rolled back. An existing Pro policy is updated as a reviewed proposal (proposedMarkdown) and published within the author's authorization. Returned URLs are verified against project state.",
		relatedTools: [
			'generate_icon_workflow',
			'generate_welcome_page_workflow',
			'generate_pin_guide',
			'generate_landing_page',
			'draft_landing_page',
			'preview_landing_page',
			'publish_landing_page',
			'set_custom_domain',
			'verify_custom_domain',
			'upload_project_media',
			'upsert_hosted_page',
			'list_privacy_policy_versions',
			'get_privacy_policy_version',
			'update_privacy_policy_with_ai',
			'publish_privacy_policy',
			'get_project_state',
		],
		doneWhen:
			'Assets show the real product; hosted links load and match actual data practices; installation/uninstallation flows work.',
	},
	{
		id: 'localization',
		actions:
			"Stage 7 — Server-side localization: text stored on Extenshi is translated into the project's languages (manifest translations plus the targetLocales decision): Pay offer titles and descriptions, license terms, privacy policy, hosted uninstall surveys, welcome pages and install instructions, and the landing page's locale pages. get_project_state `localization` lists each surface with missing and outdated counts per language and fixWith, the read and write tool that close the gap; `next` names the largest one. get_release_readiness reports the same as the non-blocking TRANSLATIONS_INCOMPLETE warning, get_pay_readiness as offer_translations, and every write that changes source text returns followUps. Offer `features` are entitlement keys the SDK checks and stay untranslated; localized paywall bullets come from the extension's own _locales through showPaywall({ features }). localize_workflow covers only the local _locales files.",
		relatedTools: [
			'get_project_state',
			'get_pay_offer_translations',
			'set_pay_offer_translations',
			'get_legal_translations',
			'set_legal_translations',
			'get_page_translations',
			'set_page_translations',
			'get_landing_page',
			'publish_landing_page',
			'get_pay_readiness',
			'get_release_readiness',
			'localize_workflow',
		],
		doneWhen:
			'get_project_state `localization.complete` is true, or each remaining gap is recorded as deliberately left in the original language.',
	},
	{
		id: 'quality-and-listing',
		actions:
			'Stage 8 — Quality and listing: each browser package is built reproducibly (CLI package), and that exact zip is installed and smoke-tested per browser (CLI test smoke); unit/integration checks run, and browser scenarios run against that zip (CLI test run on extenshi.tests.json, drafted with CLI test scenarios draft or prompt). Disclosures, permission justifications, listing copy and screenshots are reviewed against the build (CLI review-risk and generate-listing --store chrome|edge|firefox, which draft CHROMEWEBSTORE.md / EDGE.md / AMO.md — the same listing draft review-risk --listing reads back regardless of which one). A Firefox build with minified/bundled code additionally needs extenshi amo-source (source archive + BUILD.md) and a clean `web-ext lint`. With --evidence, scan, review-risk, generate-listing, test smoke and screenshots record their release evidence for the bound project; the final package is scanned. Exact commands: the CLI docs. CI runs the scaffolded extenshi-verify workflow.',
		relatedTools: ['search_docs', 'scan_extension', 'get_release_readiness'],
		doneWhen:
			'The exact versioned artifact has passing checks, retained scan/review reports and truthful store materials; unresolved findings have a disposition.',
	},
	{
		id: 'release',
		actions:
			"Stage 9 — Release: a read-only preflight checks store accounts, release evidence, exact packages and submission materials before a separate owner decision. The tested artifact is submitted within the user's publishing authorization through local MCP, CLI or the store console. Upload, submission, approval and public-listing status are recorded separately.",
		relatedTools: [
			'prepare_store_submission',
			'get_store_release_status',
			'monitor_release',
			'reconcile_store_submission',
			'manage_store_rollout',
			'publish_extension',
		],
		doneWhen:
			'Store status and installed version are verified; pending store review is reported as pending, with artifact and source commit recorded.',
	},
	{
		id: 'operate',
		actions:
			'Stage 10 — Operate: catalog listing claim, declarations and security badge, findings and uninstall feedback, optional purchase/license flow checks, and planned updates. Later versions repeat the build, review, scan, policy and release checks.',
		relatedTools: ['get_reviews', 'get_security', 'get_project_state'],
		doneWhen:
			'A handoff records repository/commit, artifacts, URLs, checks, remaining blockers, support owner and follow-up work.',
	},
] as const

/**
 * The Extension Build Map (internal-docs/plans/2026-11-03-extension-build-map.md
 * §6, §6.7), described as a process like the workflow. The CLI is the
 * implementation (tools/extenshi-cli/src/build-map*.ts); `localServerField` is
 * build-map-summary.ts.
 */
const BUILD_MAP = {
	what: 'A local page served by @extenshi/cli on 127.0.0.1: the build steps of the extension, from the idea to the live store listing, with the dependencies between them. Each step is done, in progress, waiting on the author, blocked by an unfinished step, or not needed for this extension. Steps waiting on the author (icon choice, approval of listing copy and screenshots, store accounts, submission) are counted in the header and open from there.',
	forTheAuthor:
		'One page shows what is done, what an agent is working on and where a decision is needed, instead of a long chat; visual choices such as the icon are compared there side by side. The page runs on the author’s machine, reads the project locally and works without an account.',
	commands: {
		open: 'npx @extenshi/cli@latest map: starts the map server of the project when none runs and opens the page; with the page already open in a tab, no second tab opens.',
		status:
			'npx @extenshi/cli@latest map status --json: progress, steps waiting on the author, steps in progress and steps that can start now; starts nothing.',
		decline: 'npx @extenshi/cli@latest map decline: records that the author declined the map.',
		stop: 'npx @extenshi/cli@latest map stop: stops the server; the next start reuses its port, so open tabs and links keep working.',
		stepLink: '<map url>#node=<step id> opens one step, for example #node=iconConcepts.',
		step: 'npx @extenshi/cli@latest map step <step> start|progress|done|stop --agent <label>: an agent reports on a step; `done` closes the current task, and --file proof is hashed into the evidence journal. Refused while the inputs of the step are not done.',
		brief:
			'npx @extenshi/cli@latest map status --brief: the short JSON to read every turn (progress, needsYou, agentOwes, changed, running, next, update, cursor); --fields <a,b> and --evidence <step> add parts of the full status.',
		confirm:
			'npx @extenshi/cli@latest map confirm <step> --from-chat --note "<the author’s own words>": closes a task the author marks themselves (a store account, the feedback form, the declarations) on what they said in the chat; never for the modules, never on your own judgment.',
		nothing:
			'npx @extenshi/cli@latest map step <step> done --nothing "<what you looked at and what it showed>": closes a task that had nothing to do; the map shows it as no work done.',
		consent:
			'map step <step> start answers with `consent` on a step that spends the author’s credits or sends their files to Extenshi: tell the author what it sends and spends, and get a yes before running the tool.',
		keep: 'npx @extenshi/cli@latest map step <step> keep --note "<what you redid, or why the step still stands>": takes the flag off a done step that map status lists under `changed` (what it was made from changed since it was done). Redo the work first when the change touches the step.',
		material:
			'npx @extenshi/cli@latest map step <step> material --note "<text>" --file <path> --url <https page>: leaves on a step what the author looks at before a task of their own (the store declarations, an account, a form): a note in their language, files the map opens (.html, .md, .txt, .json, .csv, images) and pages. A JSON list of { category, answer, reason, source } is drawn as a table. It replaces what was left before and closes nothing (report_build_step with materials). A step on the author’s choice between variants with no round offered is the agent’s move: it is listed under agentOwes with the command that offers them, not under needsYou. needsYou entries carry links (the pages the author needs), look (what the step shows them) and prepare (what an agent still has to leave there).',
		review:
			'npx @extenshi/cli@latest map review <step> --variant "<label>=<preview file>" (1–8, --image for thumbnails): offers the author variants to choose from on the map (iconConcepts, screenshots, listing) and prints the link to the step.',
		wait: 'npx @extenshi/cli@latest map wait [step]: waits until the author does something on the map (answers a step, marks a task, skips, switches a module, picks a variant or asks for another round), then prints it with the cursor to wait from next (--since, --json, --timeout). On the local MCP server: get_build_map with since and waitSeconds.',
		answer:
			'npx @extenshi/cli@latest map answer <step> <value>: proposes the answer to a step the author answers on the map (idea: a text; surfaces, browsers: comma-separated; pricing: one-time, subscription or both). The step shows it filled in and counts once the author saves it (report_build_step with answer).',
		update:
			'npx @extenshi/cli@latest map update: restarts the running map on that release when it is newer (newer steps or a later version); the page reloads by itself and the progress stays.',
		choose:
			'npx @extenshi/cli@latest map choose <step> <variant> | --redo "<what to change>": records the author’s answer given in the chat.',
		set: 'npx @extenshi/cli@latest map set features.<module> on|off|auto: records the author’s answer about an optional module (local stdio server: set_build_module); the author confirms the set on the map.',
	},
	modules:
		'Optional modules (analytics, uninstall, feedback, i18n, monetization, onboarding, promo, research, ci) are chosen on the Modules step. Each shows where its value comes from: the author’s choice, the code, a Dojo decision, or a default. A default is not a recommendation and is shown as not confirmed; analytics is off by default. Every module lists the steps it adds, the data that leaves the device and what changes in the privacy policy and store forms. The steps of a module stay locked (waitsOn) until the author confirms the set on the map; an agent records the author’s answers with `map set` and never confirms for them.',
	needsYou:
		'needsYou in `map status --json` and get_build_map is a list of questions, one per step waiting on the author: question, about, options with their current values, current, answer (map, dojo or chat), url or link, record (how an agent records the answer) and blocks (the steps it holds up). Put each one to the author in the same reply that reports the status, one question at a time, with a recommendation.',
	oneMapPerProject:
		'A project has exactly one map and one map server, however many agents work on it. The map lives in the main checkout: from a linked git worktree the CLI resolves the same directory in the main working tree, so every agent and every worktree reads the same .extenshi/build-map.json and reaches the same server. Running `map` again, from any terminal, agent or worktree, returns the server already running; simultaneous starts end with one server.',
	progress:
		'Statuses are derived on every read, not stored: from the project files in the main checkout (manifest and the files it names, icons, builds, packages, the store folder, CI workflows); from the Dojo project the directory is bound to (owner decisions, and release evidence and readiness gates while the map server runs with an API key, refreshed every minute); and from .extenshi/build-map.json, which holds per-step progress, reviews, the offer record, the evidence journal and a log. Work on an agent branch appears once it is in the main checkout. Agents report on steps with `map step` (local stdio server: report_build_step), and the state file is written under .extenshi/build-map.lock.',
	reviews:
		'Visual choices (iconConcepts, screenshots, listing) are made on the map: the agent offers 1–8 variants, each a preview page or image inside the project or an https address (an `npx @extenshi/cli icon preview` page fits icons), with `map review` (request_build_review). A set of images is one variant: give a folder, or the screenshots.json that `extenshi screenshots` writes, and the map draws the gallery by locale or folder; with one variant the author approves it. A preview page loads nothing but itself (inline script and style, images as data: only). The step then waits on the author, who opens each preview, picks one, or says what to change for another round. `map wait` returns the answer; get_build_map shows it under reviews. A pick that differs from an earlier one sends the steps built from the old pick back to run again. An agent never makes the pick for the author.',
	offer:
		'Offering the map is part of the workflow; using it is the author’s choice. On an existing project the offer comes in the first reply about working on it, also when that reply recommends next steps; on a new idea, right after the idea is clear. It is one yes/no question in the author’s language that ends the reply, separate from any list of suggestions rather than one of them, and after a yes the agent runs the command itself rather than handing it to the author. The server starts only after a yes. After a no, the map comes up once more at the first visual choice (usually the icon), and after a second no it is not offered again. The answer is recorded in .extenshi/build-map.json (offer: count, acceptedAt, declinedAt): `map` records a yes and `map decline` a no, so a later agent session reads the answer instead of asking again.',
	skills:
		'Steps name the published agent skills that hold the instructions for their work: the foundation steps name extension-planning, the scaffold and manifest extension-scaffold, the service worker, pages and unit tests extension-surfaces, icon steps extension-icon-design, permissions and listing copy extension-store-readiness, builds, screenshots and the browser matrix extension-testing, localization extension-localization, niche research and the pricing comparison extension-market-research, the data inventory, policy and declarations extension-compliance, the scan, its fixes and CI extension-security-scan, analytics and errors extension-analytics, the welcome page, uninstall survey and feedback form extension-onboarding-feedback, payments extension-paywall, packaging and store submission extension-release. `map status --json` and get_build_map list them under skills (steps: step id → skill names; index: name → what it teaches and the url of its SKILL.md), and `map step <step> start` (report_build_step with state start) answers with the skills of that step. An agent loads them before working on the step: the installed copy when the client has one (the Extenshi plugin ships them all), otherwise the SKILL.md at the url. Only the three store account steps name none: the author registers those accounts.',
	versions:
		'A running map keeps the @extenshi/cli release it started with. It asks npm for a newer one every few minutes, and every CLI or MCP call tells it the steps revision that program knows; while a newer release is out, the page shows an Update button. get_build_map carries map {version, graph} and, when the map and the agent differ or a newer release is out, update: one sentence on what to do. The switch is best made when no choice waits on the author; the new server takes the same port, the page reloads and the progress in .extenshi/build-map.json stays.',
	withoutTheMap:
		'Everything also works in chat: previews are linked there, the author answers there, and the agent records the answer with `map choose` (report_build_step with choice or redo). The state file is kept either way, so a map opened later shows the whole history.',
	localServerField:
		'On the local stdio server, create_project and get_project_state carry buildMap {next, running, url (while running), offered, declined, offers, home} for projectDir (default: the server’s working directory); next is one sentence on the step the offer is at (ask, reopen, once more at the first visual choice, or not again), and buildMap comes first in the answer while it has one. get_build_map, report_build_step and request_build_review read and write the map. show_build_map draws it in the conversation of a client that shows MCP Apps (Claude), where the author answers too. The hosted connector has no access to the author’s files and has none of these: its buildMap.note says where the repository keeps the offer record, and there the map opens from a terminal on the author’s machine.',
	docs: `${docs('cli')}#extenshi-map`,
} as const

/** Top-level sections of the full guide, selectable via the `sections` parameter. */
export const GUIDE_SECTIONS = [
	'tools',
	'localActions',
	'services',
	'repository',
	'workflow',
	'buildMap',
	'handoff',
	'storeMedia',
] as const
export type GuideSection = (typeof GUIDE_SECTIONS)[number]

const SECTION_SUMMARIES: Record<GuideSection, string> = {
	tools: 'Every tool registered on this connection: description, read-only/destructive hints and docs links.',
	localActions: 'Artifact scan and store publishing: availability on this connection and the local fallback.',
	services: 'Service directory: purpose, related tools, access requirements and URLs per lifecycle area.',
	repository: 'Git repository recommendation, setup, layout and secret-handling practice.',
	workflow: 'The nine lifecycle stages with descriptions, related tools and exit criteria.',
	buildMap:
		'The build map (npx @extenshi/cli map): one local progress page per project shared by every agent and git worktree, how progress reaches it, and how it is offered to the author.',
	handoff: 'Items a completed handoff records.',
	storeMedia:
		'Store screenshots per locale (CLI screenshots + scenes.json format), listing artwork sizes per store (CLI icon store-assets) and the public project media store.',
}

/**
 * Store image requirements and the scenes format. Static reference: the CLI
 * (tools/extenshi-cli/src/store-assets.ts, screenshots-scenes.ts) is the
 * implementation; sizes cite the stores' own pages.
 */
const STORE_MEDIA = {
	screenshots: {
		command:
			'npx @extenshi/cli@latest screenshots <unpacked-dir|zip> --scenes scenes.json [--locales en,de] [--store chrome,edge,firefox] [--small] [--out store-screenshots] [--json] [--evidence --listing <file> [--evidence-browser chrome,edge,firefox]]',
		requires:
			'Playwright with the full Chromium build in the project (npm i -D playwright && npx playwright install chromium); the headless shell cannot load extensions. The source build is never modified: it is staged into a temporary copy.',
		output:
			'<out>/<store>/<locale>/NN-<scene>-WxH.png, plus <out>/screenshots.json (files with sha256, verified locales, warnings).',
		evidence:
			'--evidence records one `screenshots` readiness check per shot locale and store (the store is the browser) for the project bound with `extenshi project bind`, through the same path as `extenshi evidence push`. It binds to the zip that was shot (artifactDigest; an unpacked folder is refused) and to the --listing file (inputDigest — pass the same file to release prepare --listing). The browsers are --store when given, else the extenshi-packages.json next to the zip, and each must be a store the run shoots. A store whose listing file differs (AMO.md for Firefox) needs its own run with --store and that file. Status is failed when a store and locale have no screenshots or more than the store takes (Chrome 5, Edge 6). Binding, zip and listing are checked before Chromium starts. Each record carries the PNGs of that store for the locale as attachments in the private evidence storage of the project (the evidence push --attach upload: 10 MB per file, 20 per record); identical images upload once, and uploading needs a connection.',
		localeSwitching:
			'Each locale runs in a fresh Chromium with its UI language set (--lang; LANGUAGE on Linux; -AppleLanguages on macOS, where --lang has no effect). chrome.i18n inside the extension has to report the locale and render a message from _locales/<locale>; a mismatch fails the run. A locale missing from _locales is refused.',
		determinism:
			'Fixed viewport and device scale factor, reduced motion, animations/transitions/caret disabled, UTC timezone, optional fixed clock (time), fonts and images awaited before capture, store canvas composed by a WebAssembly renderer. Identical inputs produce byte-identical PNGs on the same machine.',
		sizes: {
			chrome:
				'1280×800 (default) or 640×400 with --small; full bleed; 1–5 per locale — https://developer.chrome.com/docs/webstore/images',
			edge: '1280×800 or 640×480 with --small; up to 6 — https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension',
			firefox:
				'1280×800 recommended (1.6:1), uploaded as AMO previews — https://extensionworkshop.com/documentation/develop/create-an-appealing-listing/',
		},
		scenesFormat: {
			example: {
				version: 1,
				viewport: { width: 1280, height: 800 },
				deviceScaleFactor: 2,
				fixtures: 'fixtures',
				frame: { background: '#eef2ff', backgroundTo: '#e0e7ff', margin: 48, shadow: true, radius: 12 },
				setup: [{ storage: { area: 'local', set: { onboarded: true } } }],
				scenes: [
					{ name: 'popup', open: 'popup', steps: [{ click: '#enable' }, { wait: 300 }] },
					{
						name: 'on-a-page',
						open: 'fixture:article.{locale}.html',
						steps: [{ mouse: { x: 640, y: 330 } }],
					},
					{ name: 'options', open: 'options', crop: { selector: 'main', padding: 24 } },
				],
			},
			open: 'popup | options (from the manifest) | page:<path inside the extension> | fixture:<file under fixtures, served from 127.0.0.1> | url:https://…. {locale} and {lang} expand to the _locales code (pt_BR) and BCP 47 tag (pt-BR).',
			steps:
				'click <selector>, hover <selector>, type <selector> + text, press <key>, mouse {x,y}, scroll {x?,y}, wait <ms up to 30000>, waitFor <selector> (+state), storage {area: local|sync|session, set?, remove?, clear?} in the extension context, eval <JS expression> in the scene page.',
			sceneOptions:
				'viewport, colorScheme (light|dark), init (JS before the page scripts, e.g. stubbing chrome.tabs.query for a popup opened as a tab), crop (viewport | content — default for popup | fullPage | {selector, padding}), fit (contain — centered on the frame, not magnified past its captured pixels | cover), frame, stores (subset).',
			fileOptions:
				'viewport (default 1280×800), deviceScaleFactor (1–3), colorScheme, time (ISO date for Date.now), fixtures (dir, default the scenes file dir), animations (disabled|allow), frame {background, backgroundTo, margin, shadow, radius}, setup (steps run once per locale before the scenes), scenes (1–12).',
		},
	},
	storeAssets: {
		command:
			'npx @extenshi/cli@latest icon store-assets <icon.svg|png> [--store chrome,edge,firefox] [--out store-assets] [--background <color>] [--promo <file>] [--marquee <file>] [--font <file.ttf>]',
		outputs: {
			chrome:
				'icon-128.png (96×96 artwork + 16 px transparent padding), promo-small-440x280.png (required), marquee-1400x560.png — https://developer.chrome.com/docs/webstore/images',
			edge: 'logo-300x300.png (1:1, min 128), promo-small-440x280.png, promo-large-1400x560.png — https://learn.microsoft.com/en-us/microsoft-edge/extensions/publish/publish-extension',
			firefox:
				'icon-128.png (AMO listing icon; AMO derives 32/64), icon-64.png and icon-32.png (manifest icons) — https://mozilla.github.io/addons-server/topics/api/addons.html#addon-icon',
		},
		notes:
			'Offline WebAssembly renderer, no API key. Built-in padding in the source is trimmed rather than doubled. Tiles are composed from the icon on a tint of its colour unless --promo / --marquee artwork is given; clipped content, wrong aspect ratios and upscaled rasters are reported as warnings. <style> blocks in SVG sources are removed by the scrubber; text uses matching system fonts or --font.',
	},
	publicMedia: {
		tool: 'upload_project_media (hosted.write)',
		cli: 'npx @extenshi/cli@latest media upload <file…> --project <id>, or page publish --upload-local',
		accepts:
			'PNG, JPEG or WebP up to 2 MB, 16–4096 px per side; SVG is rasterized by the CLI (the MCP tool refuses it). Magic bytes are checked, EXIF/XMP/text metadata and trailing bytes are stripped, and the key is the SHA-256 of the stored bytes, so the URL is stable and a re-upload returns the same URL. Quota: 100 files / 50 MB per project, Dojo uploads included.',
		use: 'The returned url is accepted by publish_landing_page as screenshots[].url, a screenshots section item url, seo.ogImageUrl or logoUrl.',
	},
} as const

const AVAILABILITY =
	'Tool lists describe the tools registered on THIS connection. Registration does not prove account access, remaining credits or local prerequisites. Service URLs describe where work happens; account/project access is checked live. Exact input schemas come from MCP tools/list. This guide makes no network calls.'

function buildSections(registeredTools: readonly GuideTool[], allowed: (name: string) => boolean) {
	const names = new Set(registeredTools.map((tool) => tool.name))
	return {
		tools: registeredTools.map((tool) => ({
			...tool,
			docs: [
				...new Set(
					DEVELOPMENT_SERVICES.filter((s) => (s.tools as readonly string[]).includes(tool.name)).flatMap(
						(s) => s.urls.filter((url) => url.startsWith('https://docs.extenshi.io/')),
					),
				),
			],
		})),
		localActions: ['scan_extension', 'publish_extension'].filter(allowed).map((name) => ({
			name,
			availableInThisConnection: names.has(name),
			fallback:
				'Available through local @extenshi/mcp (stdio), or npx @extenshi/cli@latest on the machine holding the artifact. Exact commands and prerequisites: the CLI documentation.',
			docs: docs('cli'),
		})),
		services: DEVELOPMENT_SERVICES.filter(
			(service) => !service.tools.length || service.tools.some(allowed),
		).map(({ tools, ...service }) => ({
			...service,
			toolsInThisConnection: tools.filter((name) => names.has(name)),
		})),
		repository: {
			recommendation:
				'Source lives in a developer-owned Git repository; GitHub fits the existing dojo integration and GitHub Actions. An already-bound repository is reused. GitLab, Bitbucket or self-hosted Git also work with local code and CI; automatic dojo binding for them is not provided by these MCP tools.',
			setup:
				"Repository owner and visibility are the developer's choice; private unless public source is intended. GitHub connects at https://dojo.extenshi.io/integrations, and the repository is selected in the project where enabled. Repository creation and writes go through GitHub, its connector/CLI or the cabinet, with the user's authorization.",
			layout: [
				'README.md: setup, target browsers, build/test/release commands',
				'src/: extension logic and extenshi.config.js at the path supplied by the project',
				'assets/ and _locales/: icons and translations (following the chosen framework layout)',
				'tests/: behavior and browser scenarios',
				'docs/: privacy source, listing copy, support and release checklist',
				'.github/workflows/: build, tests and artifact scan',
				'dist/: generated per-browser packages; versioned artifacts attached to CI/releases',
			],
			practice:
				'Committed: source, dependency lockfile and .env.example with placeholders. Kept in local/CI secret storage: tokens, store credentials, signing keys, .env and user data. Changes go through branches and reviewable pull requests; release artifacts are associated with a source commit/tag.',
			docs: [
				'https://docs.github.com/en/repositories/creating-and-managing-repositories/quickstart-for-repositories',
				docs('cli-github-actions'),
				DEVELOPMENT_GUIDE_URL,
			],
		},
		workflow: WORKFLOW.map((stage) => ({
			...stage,
			relatedTools: stage.relatedTools.filter((name) => names.has(name)),
		})),
		buildMap: BUILD_MAP,
		storeMedia: STORE_MEDIA,
		handoff: [
			'scope and acceptance criteria',
			'project ID, repository URL, branch and commit',
			'completed/skipped/blocked stages with reasons',
			'per-browser artifact version and checks',
			'hosted policy/onboarding/support URLs',
			'store submission versus live status',
			'optional payment verification',
			'remaining actions and owners',
		],
	}
}

export type GuideSections = ReturnType<typeof buildSections>

/** Normalise a caller's `sections` argument: unknown ids are dropped, `all` expands. */
export function resolveGuideSections(requested?: readonly string[]): GuideSection[] {
	if (!requested || requested.length === 0) return []
	if (requested.includes('all')) return [...GUIDE_SECTIONS]
	return GUIDE_SECTIONS.filter((section) => requested.includes(section))
}

/**
 * Build the guide. With no `sections`, returns the compact overview: tool names,
 * workflow stage ids with exit criteria, and a table of contents. Listed
 * sections (or `all`) are returned in full.
 */
export function buildDevelopmentGuide(
	registeredTools: readonly GuideTool[],
	requested?: readonly string[],
	allowed: (name: string) => boolean = () => true,
): { schemaVersion: 2; documentation: string; availability: string } & Partial<GuideSections> &
	Record<string, unknown> {
	const included = (section: GuideSection) => section !== 'buildMap' || allowed('get_build_map')
	const sections = resolveGuideSections(requested).filter(included)
	const full = buildSections(registeredTools, allowed)
	const base = { schemaVersion: 2 as const, documentation: DEVELOPMENT_GUIDE_URL, availability: AVAILABILITY }

	if (sections.length > 0) {
		return { ...base, ...Object.fromEntries(sections.map((section) => [section, full[section]])) }
	}

	return {
		...base,
		overview:
			'Extenshi development lifecycle reference: idea and research, project and repository, scaffold, implementation, assets and hosted pages, server-side localization, quality and listing, store release, maintenance.',
		toolNames: registeredTools.map((tool) => tool.name),
		workflowStages: WORKFLOW.map(({ id, doneWhen }) => ({ id, doneWhen })),
		contents: GUIDE_SECTIONS.filter(included).map((id) => ({
			section: id,
			summary: SECTION_SUMMARIES[id],
			entries: Array.isArray(full[id]) ? (full[id] as readonly unknown[]).length : undefined,
		})),
		sectionsParameter:
			'Full sections are included when named in the `sections` argument (e.g. ["workflow", "services"]); "all" returns every section.',
	}
}
