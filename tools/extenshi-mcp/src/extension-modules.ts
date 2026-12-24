import path from 'node:path'
import { UserError } from 'fastmcp'
import { applyEdits, modify, type Node, parseTree } from 'jsonc-parser'
import { type DefaultTreeAdapterTypes, parse } from 'parse5'
import { z } from 'zod'
import { ModuleWorkspace, projectRoot } from './module-workspace.js'
import { messageSource, moduleInfo, modulePanel, starterCopy } from './starter-modules.js'
import { templateBrowser, templateModule } from './template-catalog.js'

const pages = ['popup', 'options', 'sidepanel'] as const
const kinds = [...pages, 'content', 'devtools', 'background', ...templateModule.options] as const
export const moduleRequest = z
	.object({
		dir: z
			.string()
			.min(1)
			.max(512)
			.default('.')
			.describe('Existing unpacked MV3 directory inside the local workspace. Defaults to its root.'),
		browser: templateBrowser.describe(
			'Browser for this manifest. Firefox uses sidebar_action and background scripts.',
		),
		modules: z
			.array(z.enum(kinds))
			.min(1)
			.max(kinds.length)
			.describe('Surfaces and optional features to add. Existing surface declarations are preserved.'),
		target: z
			.enum(pages)
			.optional()
			.describe(
				'Page for feature controls. Defaults to a requested page or options. An existing target is extended in place.',
			),
		matches: z
			.array(
				z
					.string()
					.max(512)
					.regex(/^https?:\/\/(?:\*\.)?[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\/[^\s\\#]*$/),
			)
			.min(1)
			.max(20)
			.optional()
			.describe(
				'Explicit HTTP(S) match patterns with named hosts, required for content. No automatic all-sites access.',
			),
	})
	.strict()
type Request = z.infer<typeof moduleRequest>
const m = 'manifest.json'
const folder = 'extenshi-modules'
const object = z.record(z.unknown())
export const manifestSchema = z.object({
	manifest_version: z.literal(3),
	name: z.string().min(1),
	version: z.string().min(1),
	description: z.string().optional(),
	default_locale: z
		.string()
		.regex(/^[A-Za-z0-9_]+$/)
		.optional(),
	theme: object.optional(),
	permissions: z.array(z.string()).optional(),
	optional_permissions: z.array(z.string()).optional(),
	action: z.object({ default_popup: z.string().optional() }).optional(),
	side_panel: z.object({ default_path: z.string() }).optional(),
	sidebar_action: z.object({ default_panel: z.string() }).optional(),
	options_ui: z.object({ page: z.string() }).optional(),
	options_page: z.string().optional(),
	background: object.optional(),
	devtools_page: z.string().optional(),
	content_scripts: z
		.array(z.object({ js: z.array(z.string()).optional(), matches: z.array(z.string()) }).passthrough())
		.optional(),
})
function checkKeys(node: Node, file: string) {
	if (node.type === 'object') {
		const seen = new Set<string>()
		for (const prop of node.children ?? []) {
			const name = prop.children?.[0].value
			if (seen.has(name)) throw new UserError(`Duplicate JSON key in ${file}.`)
			seen.add(name)
		}
	}
	for (const child of node.children ?? []) checkKeys(child, file)
}
export function readObject(source: string, file: string) {
	let data: unknown
	try {
		data = JSON.parse(source)
	} catch {
		throw new UserError(`Invalid JSON in ${file}.`)
	}
	const tree = parseTree(source)
	if (!tree || tree.type !== 'object') throw new UserError(`Expected an object in ${file}.`)
	checkKeys(tree, file)
	return data as Record<string, unknown>
}
function setField(source: string, keys: (string | number)[], value: unknown) {
	const indent = /\n([ \t]+)"/.exec(source)?.[1] ?? '  '
	return applyEdits(
		source,
		modify(source, keys, value, {
			formattingOptions: {
				insertSpaces: !indent.includes('\t'),
				tabSize: indent.length,
				eol: source.includes('\r\n') ? '\r\n' : '\n',
			},
		}),
	)
}
const page = (title: string, body: string) => `<!doctype html>
<html>
<head><meta charset="utf-8"><title>${title}</title></head>
<body>
<h1>${title}</h1>
${body}
</body>
</html>
`

function wireFeatures(work: ModuleWorkspace, file: string, modules: Request['modules'], warnings: string[]) {
	const source = work.read(file)
	if (source === null) {
		work.conflict(file, 'The target page is missing.')
		return {}
	}
	// Inspect actual nodes, then splice into the original source. Serializing the DOM
	// would rewrite the author's whitespace, entities, casing and attribute quotes.
	const doc = parse(source, { sourceCodeLocationInfo: true })
	const queue: DefaultTreeAdapterTypes.ChildNode[] = [...doc.childNodes]
	const usedIds = new Set<string>()
	const scripts = new Set<string>()
	const markers = new Set<string>()
	let end: number | undefined
	let hasBase = false
	for (const node of queue) {
		if (node.nodeName === '#comment' && 'data' in node) markers.add(node.data.trim())
		if (!('tagName' in node)) continue
		if (node.tagName === 'body') end = node.sourceCodeLocation?.endTag?.startOffset
		if (node.tagName === 'base') hasBase = true
		for (const attr of node.attrs) {
			if (attr.name === 'id') usedIds.add(attr.value)
			if (node.tagName === 'script' && attr.name === 'src') {
				const src = attr.value.split(/[?#]/, 1)[0]
				scripts.add(path.posix.resolve('/', path.posix.dirname(file), src).slice(1))
			}
		}
		for (const child of node.childNodes) queue.push(child)
	}
	if (end === undefined || hasBase) {
		work.conflict(file, 'Expected a static HTML document with a closing body tag and no base override.')
		return {}
	}
	const relative = (asset: string) => path.posix.relative(path.posix.dirname(file), asset)
	const additions: string[] = []
	const localized = modules.includes('localization')
	const copy = starterCopy(localized)
	const widgets = ['feedback', 'sync', 'subscription'] as const
	for (const id of widgets) {
		if (!modules.includes(id)) continue
		const fragment = `extenshi-${id}`
		const script = `${folder}/${id}.js`
		if (markers.has(`extenshi:${id}`)) {
			if (
				!usedIds.has(fragment) ||
				!scripts.has(script) ||
				work.read(script) === null ||
				(id === 'sync' && work.read(`${folder}/sync.css`) === null)
			)
				work.conflict(file, `Incomplete ${id} module. Check the existing markup and assets.`)
			continue
		}
		const panel = modulePanel([id], copy, 'standalone')
		const ids = [...panel.html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1])
		if (scripts.has(script) || [fragment, ...ids].some((name) => usedIds.has(name))) {
			work.conflict(file, `A script or control ID for ${id} is already in use.`)
			continue
		}
		additions.push(`<!-- extenshi:${id} -->`)
		if (id === 'feedback') {
			const config = 'src/extenshi.config.js'
			const original = work.read(config)
			if (!moduleInfo(['feedback'], original ?? '')[0]?.configured)
				warnings.push('Feedback stays disabled until EXTENSHI_CONFIG.FEEDBACK_FORM_URL names an HTTPS form.')
			if (original && !scripts.has(config)) additions.push(`<script src="${relative(config)}"></script>`)
		}
		if (id === 'sync') {
			const css = `${folder}/sync.css`
			work.create(css, 'body.compact { padding: 6px; }\nbody.compact p { margin: 4px 0; }\n')
			additions.push(`<link rel="stylesheet" href="${relative(css)}">`)
		}
		if (id === 'subscription')
			warnings.push(
				'Standalone in-memory subscription demo. No SDK installation, checkout or real entitlement.',
			)
		additions.push(
			`<section id="${fragment}">\n${panel.html}\n</section>\n<script type="module" src="${relative(script)}"></script>`,
		)
		const localize = localized
			? `for (const el of document.querySelectorAll('#${fragment} [data-i18n]')) el.textContent = message(el.dataset.i18n)\n`
			: ''
		work.create(script, localize + panel.script)
	}
	if (additions.length) {
		if (localized) work.create(`${folder}/messages.js`, messageSource)
		const eol = source.includes('\r\n') ? '\r\n' : '\n'
		const inserted = `\n${additions.join('\n')}\n`.replaceAll('\n', eol)
		work.edit(file, source.slice(0, end) + inserted + source.slice(end))
	}
	return readObject(copy.merge('{}'), 'generated messages')
}

export function planModules(cwd: string, input: Request) {
	const root = projectRoot(cwd, input.dir)
	const work = new ModuleWorkspace(root)
	const source = work.read(m)
	if (!source) throw new UserError('Expected manifest.json in the selected directory.')
	const parsed = manifestSchema.safeParse(readObject(source, m))
	if (!parsed.success || parsed.data.theme)
		throw new UserError('Expected an MV3 extension manifest with a name and version.')
	const manifest = parsed.data
	const firefox = input.browser === 'firefox'
	if ((firefox && manifest.side_panel) || (!firefox && manifest.sidebar_action))
		work.conflict(m, 'The side panel belongs to a different browser build.')
	const selected = kinds.filter((id) => input.modules.includes(id))
	const features = selected.some((id) => id === 'feedback' || id === 'sync' || id === 'subscription')
	if (input.target && !features)
		throw new UserError('A target page is only used for feedback, sync or subscription.')
	if (selected.includes('content') !== Boolean(input.matches))
		throw new UserError('Provide matches exactly when adding a content script.')
	const target = input.target ?? pages.find((id) => selected.includes(id)) ?? 'options'
	const warnings: string[] = []
	const addedPermissions: string[] = []
	const addedMatches: string[] = []
	let updated = source
	function set(key: string[], value: unknown) {
		updated = setField(updated, key, value)
	}
	function requirePermission(permission: string) {
		if (manifest.permissions?.includes(permission)) return
		if (manifest.optional_permissions?.includes(permission)) {
			work.conflict(m, `${permission} is optional. Decide whether to make it required first.`)
			return
		}
		addedPermissions.push(permission)
	}
	if (selected.includes('sync')) requirePermission('storage')
	const entries = {
		popup: manifest.action?.default_popup,
		options: manifest.options_ui?.page ?? manifest.options_page,
		sidepanel: firefox ? manifest.sidebar_action?.default_panel : manifest.side_panel?.default_path,
	}
	const declarations = {
		popup: ['action', 'default_popup'],
		options: ['options_ui', 'page'],
		sidepanel: firefox ? ['sidebar_action', 'default_panel'] : ['side_panel', 'default_path'],
	}
	for (const id of pages) {
		if (!selected.includes(id) && !(features && id === target)) continue
		const file = `${folder}/${id}.html`
		if (entries[id]) {
			if (selected.includes(id) && entries[id] !== file)
				work.conflict(m, `${id} is already declared. Omit it from modules to keep the existing page.`)
			if (entries[id] === file && work.read(file) === null) work.conflict(file, 'Declared page is missing.')
		} else {
			if (id === 'popup' && manifest.action)
				warnings.push('A popup replaces the toolbar click event. Check any action.onClicked handler.')
			set(declarations[id], file)
			work.create(
				file,
				page(
					{ popup: 'Popup', options: 'Options', sidepanel: 'Side panel' }[id],
					'<p>Ready to customize.</p>',
				),
			)
			entries[id] = file
		}
		if (id === 'sidepanel' && !firefox) requirePermission('sidePanel')
	}
	if (selected.includes('content')) {
		const file = `${folder}/content.js`
		const matches = [...new Set(input.matches)]
		const existing = manifest.content_scripts?.find((s) => s.js?.includes(file))
		if (existing) {
			if (JSON.stringify(existing.matches) !== JSON.stringify(matches) || work.read(file) === null)
				work.conflict(m, 'The existing content script has different matches or is missing.')
		} else {
			addedMatches.push(...matches)
			updated = setField(updated, ['content_scripts', -1], { matches, js: [file], run_at: 'document_idle' })
			work.create(
				file,
				"// Runs only on the sites selected in manifest.json.\nconsole.debug('Extension content script ready')\n",
			)
		}
	}
	if (selected.includes('background')) {
		const file = `${folder}/background.js`
		if (manifest.background) {
			const bg = manifest.background
			if (
				(firefox ? !(Array.isArray(bg.scripts) && bg.scripts.includes(file)) : bg.service_worker !== file) ||
				work.read(file) === null
			)
				work.conflict(m, 'A background entry already exists or its file is missing. Keep its event handlers.')
		} else {
			set(['background'], firefox ? { scripts: [file] } : { service_worker: file })
			work.create(
				file,
				"chrome.runtime.onInstalled.addListener(() => console.debug('Extension installed'))\n",
			)
		}
	}
	if (selected.includes('devtools')) {
		const file = `${folder}/devtools.html`
		if (manifest.devtools_page) {
			if (
				manifest.devtools_page !== file ||
				[file, `${folder}/devtools.js`, `${folder}/panel.html`].some((p) => work.read(p) === null)
			)
				work.conflict(m, 'A DevTools page already exists or its files are missing.')
		} else {
			set(['devtools_page'], file)
			work.create(file, page('Developer tools', '<script src="devtools.js"></script>'))
			work.create(
				`${folder}/devtools.js`,
				`chrome.devtools.panels.create('Extension', '', '${folder}/panel.html')\n`,
			)
			work.create(`${folder}/panel.html`, page('Extension', '<p>Developer tools panel</p>'))
		}
	}
	const messages: Record<string, unknown> = {}
	if (features) {
		const file = entries[target]
		if (!file || !file.endsWith('.html')) work.conflict(m, 'Feature controls require a static .html target.')
		else Object.assign(messages, wireFeatures(work, file, selected, warnings))
	}
	if (selected.includes('localization')) {
		const locale = manifest.default_locale ?? 'en'
		const file = `_locales/${locale}/messages.json`
		const original = work.read(file)
		if (manifest.default_locale && !original) work.conflict(file, 'The default locale catalog is missing.')
		if (!manifest.default_locale) set(['default_locale'], locale)
		let catalog = original ?? '{}\n'
		const known = Object.keys(readObject(catalog, file)).map((key) => key.toLowerCase())
		for (const key of ['name', 'description'] as const) {
			const value = manifest[key]
			if (!value || /^__MSG_.+__$/.test(value)) continue
			const id = `extenshi_${key}`
			messages[id] = { message: value.replaceAll('$', '$$$$') }
			set([key], `__MSG_${id}__`)
		}
		for (const [key, value] of Object.entries(messages)) {
			if (known.includes(key.toLowerCase()))
				work.conflict(file, `Existing translation key ${key} is reserved by the project.`)
			else catalog = setField(catalog, [key], value)
		}
		work.edit(file, catalog)
		warnings.push(
			'Review the source catalog and translate new messages with extenshi localize. Other locales are unchanged.',
		)
	}
	if (addedPermissions.length) set(['permissions'], [...(manifest.permissions ?? []), ...addedPermissions])
	// Extenshi starters copy an explicit asset list. Keep their custom build logic intact.
	const assets = [...work.changes.keys()].filter(
		(file) => file.startsWith(`${folder}/`) || file.startsWith('_locales/'),
	)
	if (assets.length) {
		const build = work.read('build.mjs')
		if (build?.includes('// Only extension assets ship.')) {
			const list = /^const files = (\[[^\]]*\])$/m.exec(build)
			if (!list) work.conflict('build.mjs', 'The starter asset list was customized. Merge assets manually.')
			else {
				const files = z.array(z.string()).parse(JSON.parse(list[1]))
				const missing = assets.filter((file) => !files.includes(file))
				if (missing.length)
					work.edit(
						'build.mjs',
						build.replace(list[0], () => `const files = ${JSON.stringify([...files, ...missing], null, 2)}`),
					)
			}
		} else
			warnings.push('For custom build systems, include the listed runtime files in the packaged extension.')
	}
	work.edit(m, updated)
	return {
		work,
		summary: {
			dir: input.dir,
			browser: input.browser,
			modules: selected,
			target: features ? target : undefined,
			addedPermissions,
			addedMatches,
			warnings,
		},
	}
}
