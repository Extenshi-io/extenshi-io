import { UserError } from 'fastmcp'
import { z } from 'zod'
import { EXTENSION_TEMPLATE_IDS, getExtensionTemplate } from './extension-templates.js'
import { messageSource, moduleInfo, modulePanel, starterCopy } from './starter-modules.js'
import {
	compatible,
	examples,
	type Filters,
	minimumPermissions,
	selectedModules,
	TEMPLATE_VERSION,
	templateBrowser,
} from './template-catalog.js'
import {
	buildSource,
	json,
	mountPoint,
	networkRules,
	projectPackage,
	starterWorkflow,
	taskSource,
	tsConfig,
	uiSource,
} from './template-sources.js'

const schema = z
	.object({
		browser: templateBrowser,
		templates: z.array(z.enum(EXTENSION_TEMPLATE_IDS)),
		files: z.array(
			z
				.object({
					path: z.string(),
					encoding: z.enum(['utf-8', 'base64']),
					role: z.enum(['package', 'doc']),
					content: z.string(),
				})
				.passthrough(),
		),
	})
	.passthrough()
type File = z.infer<typeof schema>['files'][number]
const manifestSchema = z
	.object({
		manifest_version: z.literal(3),
		default_locale: z
			.string()
			.regex(/^[a-zA-Z0-9_]+$/)
			.optional(),
		action: z.object({ default_popup: z.string().optional() }).passthrough().optional(),
		side_panel: z.object({ default_path: z.string().optional() }).passthrough().optional(),
		sidebar_action: z.object({ default_panel: z.string().optional() }).passthrough().optional(),
		permissions: z.array(z.string()).optional(),
		optional_permissions: z.array(z.string()).optional(),
		host_permissions: z.array(z.string()).optional(),
		optional_host_permissions: z.array(z.string()).optional(),
		content_scripts: z.array(z.object({ matches: z.array(z.string()) }).passthrough()).optional(),
	})
	.passthrough()

/** Keep the original, version-skew-tolerant BFF response for existing calls.
 * Only transform a new project's in-memory files on explicit opt-in. */
export function projectScaffold(raw: unknown, options: Filters & { preview?: boolean }) {
	const modules = selectedModules(options.modules)
	const enhanced = !!(options.framework || options.task || modules.length)
	if (!enhanced && !options.preview) return raw
	const parsed = schema.safeParse(raw)
	if (!parsed.success)
		throw new UserError('This server returned an incompatible scaffold. Check the project and browser.')
	const { files, browser, templates, ...details } = parsed.data
	if (options.browser && options.browser !== browser)
		throw new UserError('The returned browser differs from the requested target.')
	const framework = options.framework ?? 'vanilla'
	const task = options.task ?? 'starter'
	const example = examples[task]
	if (!compatible(templates, framework, task, modules))
		throw new UserError(
			`This starter needs a ${example.surface ?? 'popup or sidepanel'} surface. Check the saved project types.`,
		)

	const seen = new Set<string>()
	function validate(path: string) {
		if (
			!path ||
			/[\\:\p{Cc}]/u.test(path) ||
			path.split('/').some((s) => !s || s === '.' || s === '..') ||
			seen.has(path.toLowerCase())
		)
			throw new UserError('The scaffold contains an unsafe or conflicting path.')
		seen.add(path.toLowerCase())
	}
	for (const file of files) validate(file.path)
	function text(path: string) {
		const file = files.find((f) => f.path === path)
		if (!file || file.encoding !== 'utf-8' || file.role !== 'package')
			throw new UserError(`Missing packaged text file ${path}.`)
		return file
	}
	function add(path: string, content: string, role: File['role'] = 'doc') {
		validate(path)
		files.push({ path, content, encoding: 'utf-8', role })
	}

	const manifestFile = text('manifest.json')
	let manifest: z.infer<typeof manifestSchema>
	try {
		manifest = manifestSchema.parse(JSON.parse(manifestFile.content))
	} catch {
		throw new UserError('This scaffold needs a valid Manifest V3 manifest.')
	}
	const surface = example.surface ?? templates.find((t) => t === 'popup' || t === 'sidepanel')
	const required = minimumPermissions(templates, browser, task, modules)
	const added = required.filter((p) => !manifest.permissions?.includes(p))
	const ts = framework !== 'vanilla'
	const subscription = modules.includes('subscription')
	const localized = modules.includes('localization')
	const copy = starterCopy(localized)
	const info = moduleInfo(modules, modules.includes('feedback') ? text('src/extenshi.config.js').content : '')
	const extra = modulePanel(modules, copy)
	if (localized && !manifest.default_locale) throw new UserError('Localization requires a default locale.')
	const catalog = localized ? text(`_locales/${manifest.default_locale}/messages.json`) : null
	const bundleConfig =
		browser !== 'firefox' &&
		['src/background.js', 'src/extenshi.config.js'].every((path) =>
			files.some((f) => f.path === path && f.role === 'package'),
		)
	if (enhanced) {
		if (added.length) {
			manifest.permissions = [...(manifest.permissions ?? []), ...added]
			if (manifest.optional_permissions)
				manifest.optional_permissions = manifest.optional_permissions.filter((p) => !added.includes(p))
		}
		if (task === 'declarative-net-request') {
			if (manifest.declarative_net_request)
				throw new UserError(
					'This project already declares network rules. Review them before adding another ruleset.',
				)
			add('rules/demo.json', json(networkRules), 'package')
			manifest.declarative_net_request = {
				rule_resources: [{ id: 'demo', enabled: true, path: 'rules/demo.json' }],
			}
		}
		if (added.length || task === 'declarative-net-request') manifestFile.content = json(manifest)
		if (surface) {
			const entry =
				surface === 'popup'
					? manifest.action?.default_popup
					: browser === 'firefox'
						? manifest.sidebar_action?.default_panel
						: manifest.side_panel?.default_path
			if (entry !== getExtensionTemplate(surface).entry)
				throw new UserError('The manifest does not point to the selected starter surface.')
			const html = text(entry)
			const placeholder = /<p data-i18n="[^"]+"><\/p>/
			if (
				!placeholder.test(html.content) ||
				!html.content.includes('</body>') ||
				html.content.includes('id="starter"')
			)
				throw new UserError(
					'The project uses an unfamiliar panel layout. Review the original scaffold first.',
				)
			html.content = html.content
				.replace(placeholder, [mountPoint(task, copy), ...extra.html.split('\n')].join('\n\t\t'))
				.replace(
					'</style>',
					`${
						modules.includes('sync')
							? 'body.compact { padding: 6px; } body.compact p { margin: 4px 0; }\n'
							: ''
					}output { display: block; white-space: pre-wrap; margin: 12px 0; }\n\t\t</style>`,
				)
				.replace(
					'</body>',
					[
						'\t<script type="module" src="starter.js"></script>',
						...(extra.script ? ['\t<script type="module" src="modules.js"></script>'] : []),
						'</body>',
					].join('\n\t'),
				)
			if (extra.script) add('src/modules.js', extra.script, subscription ? 'doc' : 'package')
			add('src/task.js', taskSource(task, copy), ts ? 'doc' : 'package')
			if (ts) validate('src/starter.js')
			add(
				`src/starter.${ts ? (framework === 'react-ts' ? 'tsx' : 'ts') : 'js'}`,
				uiSource(task, framework, copy),
				ts ? 'doc' : 'package',
			)
		}
		if (catalog && surface) {
			catalog.content = copy.merge(catalog.content)
			add('src/messages.js', messageSource, 'package')
		}
		add('package.json', projectPackage(framework, subscription))
		add('.gitignore', 'node_modules/\ndist/\n.extenshi/packages/\n')
		const verify = files.find((f) => f.path === '.github/workflows/extenshi-verify.yml')
		if (verify) verify.content = starterWorkflow(verify.content)
		if (ts) add('tsconfig.json', tsConfig)
		add(
			'build.mjs',
			buildSource(
				files.filter((f) => f.role === 'package').map((f) => f.path),
				framework,
				{ bundleConfig, subscription, localized },
			),
		)
	}
	const open =
		surface === 'popup'
			? 'popup'
			: surface === 'sidepanel'
				? browser === 'firefox'
					? 'sidebar'
					: 'side_panel'
				: 'page:manifest.json'
	const scenario = {
		format: 'extenshi.tests',
		version: 1,
		isolation: 'none',
		provenance: { source: 'draft', generator: `extenshi-template/${TEMPLATE_VERSION}` },
		scenarios: [
			{
				id: task,
				title: surface ? 'Check the starter interface' : 'Check the packaged manifest',
				open,
				evidence: {
					source: 'manifest',
					quote: surface ? getExtensionTemplate(surface).entry : 'manifest_version',
				},
				steps: [
					{ expectManifest: { cspSelf: true } },
					...(surface && enhanced
						? [localized ? { waitFor: '#starter button' } : { expectText: example.button }]
						: []),
					...(modules.includes('feedback') ? [{ waitFor: '#feedback' }] : []),
					...(modules.includes('sync') ? [{ waitFor: '#compact' }] : []),
					...(subscription ? [{ waitFor: '#subscription' }] : []),
					...(surface ? [{ expectRendered: true }] : []),
					{ expectNoConsoleError: true },
				],
			},
		],
	}
	const commands = [
		...(ts || subscription ? ['npm install --ignore-scripts'] : []),
		'npm run build',
		`extenshi package dist --browser ${browser}`,
		...['smoke', 'run'].map(
			(name) => `extenshi test ${name} .extenshi/packages/extenshi-packages.json --browser ${browser}`,
		),
	]
	if (enhanced) {
		add('extenshi.tests.json', json(scenario))
		const readme = files.find((f) => f.path === 'README.md')
		if (readme) {
			const instructions =
				browser === 'firefox'
					? readme.content.replace(
							/## Load it unpacked[\s\S]*?## Files/,
							'## Load it temporarily\n\nOpen about:debugging, select This Firefox, then Load Temporary Add-on and choose dist/manifest.json.\n\n## Files',
						)
					: readme.content.replace('select this directory.', 'select the generated dist directory.')
			readme.content = `# Starter ${TEMPLATE_VERSION} · ${task} · ${framework}

${example.description}

${info.map((m) => `- ${m.id} — ${m.description}${'next' in m && m.next ? ` ${m.next}` : ''}`).join('\n')}
${localized ? 'Use extenshi localize prepare . --output ../translation-request with the target locales in localization.json. Apply reviewed translations, run extenshi localize check . and rebuild.' : ''}
${subscription ? 'The mock subscription resets on reload. Remove the demo and the extenshi.starter.subscription marker in package.json before integrating a real offer.' : ''}
Build from the repository root. Load the generated dist directory in the browser.
The tests require the Extenshi CLI and a local test browser.

    ${commands.join('\n    ')}

${instructions}`
		}
	}
	const template = {
		version: TEMPLATE_VERSION,
		framework,
		task,
		...(modules.length ? { modules: info } : {}),
		minimumPermissions: required,
		addedPermissions: enhanced ? added : [],
		permissions: manifest.permissions ?? [],
		optionalPermissions: manifest.optional_permissions ?? [],
		hostPermissions: manifest.host_permissions ?? [],
		optionalHostPermissions: manifest.optional_host_permissions ?? [],
		matches: manifest.content_scripts?.flatMap((s) => s.matches) ?? [],
		...(enhanced
			? {
					commands,
					generatedFiles: [
						...(bundleConfig ? ['dist/src/background.js'] : []),
						...(ts ? ['dist/src/starter.js'] : []),
						...(subscription ? ['dist/src/modules.js'] : []),
					],
				}
			: {}),
		...(options.preview ? { exampleTest: scenario } : {}),
	}
	if (options.preview)
		return {
			browser,
			templates,
			template,
			preview: true,
			files: files.map(({ path, encoding, role, content }) => ({
				path,
				encoding,
				role,
				bytes: Buffer.byteLength(content, encoding === 'base64' ? 'base64' : 'utf8'),
			})),
		}
	return { ...details, browser, templates, template, files }
}
