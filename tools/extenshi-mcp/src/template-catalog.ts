import { z } from 'zod'
import { type ExtensionTemplateId, extensionTemplateRequiredPermissions } from './extension-templates.js'

export const TEMPLATE_VERSION = '1.1.0'
export const templateBrowser = z.enum(['chrome', 'edge', 'firefox'])
export const templateFramework = z.enum(['vanilla', 'react-ts', 'vue-ts'])
export const templateTask = z.enum(['starter', 'text-selection', 'ai-assistant', 'declarative-net-request'])
export type Browser = z.infer<typeof templateBrowser>
export type Framework = z.infer<typeof templateFramework>
export type Task = z.infer<typeof templateTask>
export const templateModule = z.enum(['localization', 'feedback', 'sync', 'subscription'])
export type StarterModule = z.infer<typeof templateModule>
export const PAY_VERSION = '0.13.0'
export const moduleDescriptions: Record<StarterModule, string> = {
	localization:
		'Use browser i18n for starter strings. Review English source messages before translating with extenshi localize.',
	feedback:
		'Open the project feedback form on click. Without a configured HTTPS form the link stays disabled.',
	sync: 'Sync only a compact layout preference with browser storage.sync. Requires storage and browser account sync for cross-device updates.',
	subscription: `Test paid and free access offline with @extenshi/pay ${PAY_VERSION} in mock mode. No live key, checkout or charges.`,
}
export type Filters = { browser?: Browser; framework?: Framework; task?: Task; modules?: StarterModule[] }
export function selectedModules(modules: readonly StarterModule[] = []) {
	return templateModule.options.filter((id) => modules.includes(id))
}
export const templateFilters = {
	modules: z
		.array(templateModule)
		.max(templateModule.options.length)
		.optional()
		.describe(
			'Optional modules for a new starter. Feedback, sync and offline subscription controls need a popup or side panel. Localization can also use existing content strings.',
		),
	browser: templateBrowser.optional().describe('Target browser for manifest keys and permissions.'),
	framework: templateFramework
		.optional()
		.describe(
			'Vanilla JS, React with TypeScript or Vue with TypeScript. Framework UIs need a popup or side panel.',
		),
	task: templateTask
		.optional()
		.describe(
			'Starter or working example. Text selection and network rules use a popup. The local AI assistant uses a side panel.',
		),
}
export const frameworks = {
	vanilla: 'Vanilla JS',
	'react-ts': 'React + TypeScript',
	'vue-ts': 'Vue + TypeScript',
}
interface Example {
	surface: 'popup' | 'sidepanel' | null
	permissions: string[]
	description: string
	button: string
}
export const examples: Record<Task, Example> = {
	starter: {
		surface: null,
		permissions: [],
		description: 'Build the selected surfaces and check their manifest and UI.',
		button: 'Try the starter',
	},
	'text-selection': {
		surface: 'popup',
		permissions: ['activeTab', 'scripting'],
		description: 'Read the current selection on a toolbar click. The text stays in the popup.',
		button: 'Read selection',
	},
	'ai-assistant': {
		surface: 'sidepanel',
		permissions: [],
		description:
			'Summarize pasted text with an available on-device model. Otherwise show a local prompt to copy. No server or model download.',
		button: 'Summarize locally',
	},
	'declarative-net-request': {
		surface: 'popup',
		permissions: ['declarativeNetRequest'],
		description: 'Toggle a static rule blocking only example.com/demo-ad/ images.',
		button: 'Toggle image rule',
	},
}

export function minimumPermissions(
	ids: readonly ExtensionTemplateId[],
	browser: Browser | undefined,
	task: Task = 'starter',
	modules: readonly StarterModule[] = [],
) {
	return [
		...new Set([
			...extensionTemplateRequiredPermissions(ids),
			...examples[task].permissions,
			...(modules.includes('sync') ? ['storage'] : []),
		]),
	].filter((p) => browser !== 'firefox' || p !== 'sidePanel')
}

export function compatible(
	ids: readonly ExtensionTemplateId[],
	framework: Framework,
	task: Task,
	modules: readonly StarterModule[] = [],
) {
	const { surface } = examples[task]
	if (surface) return ids.includes(surface)
	return (
		(framework === 'vanilla' && modules.every((id) => id === 'localization')) ||
		ids.includes('popup') ||
		ids.includes('sidepanel')
	)
}
