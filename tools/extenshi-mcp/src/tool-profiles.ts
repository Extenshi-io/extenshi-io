import { DEVELOPMENT_SERVICES } from './development-guide.js'

type Service = (typeof DEVELOPMENT_SERVICES)[number]['id']
const serviceTools = (...ids: Service[]) =>
	DEVELOPMENT_SERVICES.filter((service) => ids.includes(service.id)).flatMap((service) => [...service.tools])

const shared = [
	'get_development_guide',
	'search_docs',
	'get_skill',
	'connection_diagnostics',
	'get_credit_balance',
]
const project = ['list_my_projects', 'get_project_state']
const testing = [
	'plan_extension_modules',
	'apply_extension_modules',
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
]

// These are subsets of the existing transport registry. No profile grants a capability.
const profiles = {
	research: {
		tools: ['search_extensions', 'get_extension', 'get_reviews', 'market_overview', 'plan_extension_mvp'],
		skills: ['extension-market-research', 'extension-planning'],
	},
	security: {
		tools: ['get_extension', 'get_security', 'get_risk_by_store_ids', 'scan_extension'],
		skills: ['extension-security-scan', 'extension-vetting', 'installed-extensions-audit'],
	},
	develop: {
		tools: [
			...project,
			...testing,
			...serviceTools('manifest', 'icons'),
			'create_project',
			'get_decisions',
			'propose_decision',
			'get_project_workspace',
			'get_browser_matrix',
			'import_manifest',
			'diff_project_state',
			'apply_project_patch',
			'record_project_evidence',
			'create_ci_ingest_secret',
			'get_build_map',
			'show_build_map',
			'report_build_step',
			'set_build_module',
			'request_build_review',
		],
		skills: [
			'extension-planning',
			'extension-build',
			'extension-scaffold',
			'extension-surfaces',
			'extension-testing',
			'extension-icon-design',
			'extension-browser-changes',
			'extension-analytics',
		],
	},
	release: {
		tools: [
			...project,
			...serviceTools('verification-and-ci', 'publishing', 'privacy'),
			'get_approval',
			'set_store_listing',
		],
		skills: ['extension-compliance', 'extension-release', 'extension-store-readiness', 'extension-testing'],
	},
	growth: {
		tools: [
			...project,
			...serviceTools('onboarding', 'listing-and-marketing', 'privacy'),
			'get_approval',
			'get_reviews',
			'localize_workflow',
			'set_store_listing',
			'verify_hosted_artifact',
			'remove_hosted_page',
			'list_hosted_pages',
		],
		skills: [
			'extension-localization',
			'extension-onboarding-feedback',
			'extension-analytics',
			'extension-compliance',
		],
	},
	monetization: {
		tools: [...project, ...serviceTools('monetization'), 'get_approval'],
		skills: ['extension-paywall'],
	},
}

export type Profile = keyof typeof profiles | 'all'
export interface ToolPolicy {
	profiles?: ReadonlySet<Profile>
	noShip: boolean
}

export function parseToolPolicy(args: readonly string[], envProfiles?: string): ToolPolicy {
	let selected: string | undefined
	let noShip = false
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]
		if (arg === '--no-ship') noShip = true
		else if (arg === '--profiles' || arg.startsWith('--profiles=')) {
			if (selected !== undefined) throw new Error('Use --profiles once with a comma-separated list.')
			selected = arg === '--profiles' ? (args[++i] ?? '') : arg.slice('--profiles='.length)
		} else throw new Error(`Unknown option: ${arg}. Use --profiles=<list> and/or --no-ship.`)
	}
	selected ??= envProfiles
	if (selected === undefined) return { noShip }
	const names = new Set<Profile>()
	for (const name of selected.split(',').map((part) => part.trim())) {
		if (name !== 'all' && !Object.hasOwn(profiles, name)) {
			throw new Error(`Invalid MCP profile "${name}". Choose from: ${Object.keys(profiles).join(', ')}, all.`)
		}
		names.add(name as Profile)
	}
	return { profiles: names, noShip }
}

export function explicitDevelop(policy?: ToolPolicy): boolean {
	return Boolean(policy?.profiles?.has('develop') || policy?.profiles?.has('all'))
}

function selected(group: 'tools' | 'skills', name: string, policy?: ToolPolicy): boolean {
	if (!policy?.profiles || policy.profiles.has('all')) return true
	for (const profile of policy.profiles) {
		if (profile !== 'all' && profiles[profile][group].includes(name)) return true
	}
	return false
}

export function toolAllowed(name: string, policy?: ToolPolicy): boolean {
	// Exclude both package dispatch and changes to a live audience.
	if (policy?.noShip && (name === 'publish_extension' || name === 'manage_store_rollout')) return false
	if (
		!policy?.profiles &&
		[
			'plan_extension_mvp',
			'get_store_release_status',
			'monitor_release',
			'prepare_store_submission',
			'reconcile_store_submission',
			'manage_store_rollout',
			// Only a key with the custom HTML permissions can use these, so they are opt-in (growth, all).
			'get_custom_html',
			'upload_custom_html',
			'publish_custom_homepage',
			'publish_custom_welcome_page',
			'restore_page_builder',
		].includes(name)
	)
		return false
	if (testing.includes(name)) return explicitDevelop(policy)
	return shared.includes(name) || selected('tools', name, policy)
}

export function skillAllowed(name: string, policy?: ToolPolicy): boolean {
	if (policy?.noShip && name === 'extension-release') return false
	return selected('skills', name, policy)
}
