import { UserError } from 'fastmcp'
import type { StarterCopy } from './starter-modules.js'
import { examples, type Framework, PAY_VERSION, type Task } from './template-catalog.js'

// Sources are emitted as files. The MCP server never runs the generated
// build or evaluates developer input. Only fixed catalog strings enter JS.
function actions(copy: StarterCopy): Record<Task, () => string> {
	return {
		starter: () => `return ${copy.expr('Ready', 'The extension is ready.')}`,
		'text-selection': () => `const api = globalThis.browser ?? chrome
	const [tab] = await api.tabs.query({ active: true, currentWindow: true })
	if (tab?.id == null) return ${copy.expr('NoTab', 'Open a web page first.')}
	const [frame] = await api.scripting.executeScript({
		target: { tabId: tab.id },
		func: () => window.getSelection()?.toString().slice(0, 4000)
	})
	return frame?.result || ${copy.expr('Selection', 'Select text on the page and try again.')}`,
		'ai-assistant': () => `const text = document.querySelector('#passage').value.trim()
	if (!text) return ${copy.expr('NoPassage', 'Paste a passage first.')}
	const prompt = ${copy.expr('Prompt', 'Summarize this passage in three short sentences.')} + '\\n\\n' + text
	const model = globalThis.LanguageModel
	if (!model || await model.availability() !== 'available') {
		return ${copy.expr('NoModel', 'Local AI is unavailable. Copy this prompt to use elsewhere.')} + '\\n\\n' + prompt
	}
	const session = await model.create()
	try {
		return await session.prompt(prompt)
	} finally {
		session.destroy()
	}`,
		'declarative-net-request': () => `const rules = (globalThis.browser ?? chrome).declarativeNetRequest
	const enabled = (await rules.getEnabledRulesets()).includes('demo')
	await rules.updateEnabledRulesets(enabled
		? { disableRulesetIds: ['demo'] }
		: { enableRulesetIds: ['demo'] })
	return enabled ? ${copy.expr('Disabled', 'Demo rule disabled.')} : ${copy.expr('Enabled', 'Demo rule enabled.')}`,
	}
}

export const networkRules = [
	{
		id: 1,
		priority: 1,
		action: { type: 'block' },
		condition: { urlFilter: '|https://example.com/demo-ad/', resourceTypes: ['image'] },
	},
]

export function taskSource(task: Task, copy: StarterCopy) {
	return `${copy.prelude}async function run() {
	${actions(copy)[task]()}
}

export async function perform() {
	try {
		return await run()
	} catch {
		return ${copy.expr('Failed', 'This action is unavailable here. Check the browser and permissions.')}
	}
}
`
}

export function mountPoint(task: Task, copy: StarterCopy) {
	const field =
		task === 'ai-assistant'
			? `<label for="passage"${copy.attr('Passage', 'Passage')}>Passage</label><textarea id="passage" rows="5" maxlength="4000" style="width:100%"></textarea>`
			: ''
	return `<section aria-label="Starter">
			<p${copy.attr('Description', examples[task].description)}>${examples[task].description}</p>
			${field}
			<div id="starter"></div>
		</section>`
}

export function uiSource(task: Task, framework: Framework, copy: StarterCopy) {
	const button = copy.expr('Button', examples[task].button)
	const source = `${copy.prelude}import { perform } from './task.js'
const label = ${button}
const root = document.getElementById('starter')
if (!root) throw new Error('Missing starter container')
`
	if (framework === 'react-ts')
		return (
			source +
			`import { useState } from 'react'
import { createRoot } from 'react-dom/client'

function Starter() {
	const [busy, setBusy] = useState(false)
	const [message, setMessage] = useState('')
	async function handleClick() {
		setBusy(true)
		setMessage(await perform())
		setBusy(false)
	}
	return <>
		<button disabled={busy} onClick={handleClick}>{label}</button>
		<output>{message}</output>
	</>
}
createRoot(root).render(<Starter />)
`
		)
	if (framework === 'vue-ts')
		return (
			source +
			`import { createApp, h, ref } from 'vue'

createApp({
	setup() {
		const busy = ref(false)
		const message = ref('')
		async function onClick() {
			busy.value = true
			message.value = await perform()
			busy.value = false
		}
		return () => [
			h('button', { disabled: busy.value, onClick }, label),
			h('output', message.value)
		]
	}
}).mount(root)
`
		)
	return (
		source +
		`
const button = document.createElement('button')
button.textContent = label
const output = document.createElement('output')
button.addEventListener('click', async () => {
	button.disabled = true
	output.textContent = await perform()
	button.disabled = false
})
root.append(button, output)
`
	)
}

export const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

export function projectPackage(framework: Framework, subscription: boolean) {
	const ts = framework !== 'vanilla'
	return json({
		name: 'extension-starter',
		private: true,
		type: 'module',
		scripts: { build: ts ? 'tsc --noEmit && node build.mjs' : 'node build.mjs' },
		...(ts
			? {
					dependencies:
						framework === 'react-ts' ? { react: '19.3.1', 'react-dom': '19.3.1' } : { vue: '3.5.48' },
				}
			: {}),
		...(subscription ? { extenshi: { starter: { subscription: 'mock' } } } : {}),
		...(ts || subscription
			? {
					devDependencies: {
						esbuild: '0.28.2',
						...(subscription ? { '@extenshi/pay': PAY_VERSION } : {}),
						...(ts ? { typescript: '5.9.3' } : {}),
						...(framework === 'react-ts' ? { '@types/react': '19.3.0', '@types/react-dom': '19.3.0' } : {}),
					},
				}
			: {}),
	})
}

export const tsConfig = json({
	compilerOptions: {
		target: 'ES2022',
		module: 'ESNext',
		moduleResolution: 'Bundler',
		jsx: 'react-jsx',
		strict: true,
		allowJs: true,
		skipLibCheck: true,
		types: [],
	},
	include: ['src/starter.ts', 'src/starter.tsx', 'src/task.js'],
})

export function buildSource(
	paths: string[],
	framework: Framework,
	{
		bundleConfig,
		subscription,
		localized,
	}: { bundleConfig: boolean; subscription: boolean; localized: boolean },
) {
	const worker = bundleConfig
		? `
// Load the config in the same step as the Chromium service worker. This avoids
// a second importScripts request during startup. Firefox orders both scripts
// in the manifest. The source config remains the single editable copy.
const { readFile, writeFile } = await import('node:fs/promises')
const config = await readFile('src/extenshi.config.js', 'utf8')
const background = await readFile('src/background.js', 'utf8')
await writeFile('dist/src/background.js', config + '\\n;\\n' + background)
`
		: ''
	const locales = localized
		? `
// Include new reviewed translations added by extenshi localize apply.
const { readdir, lstat } = await import('node:fs/promises')
for (const locale of await readdir('_locales', { withFileTypes: true })) {
	if (!locale.isDirectory() || !/^[a-zA-Z0-9_]+$/.test(locale.name)) continue
	const catalog = '_locales/' + locale.name + '/messages.json'
	if (!(await lstat(catalog)).isFile()) throw new Error('Expected a regular file at ' + catalog)
	if (!files.includes(catalog)) files.push(catalog)
}
`
		: ''
	const bundle =
		framework === 'vanilla' && !subscription
			? ''
			: `
const { build } = await import('esbuild')
await build({
	entryPoints: ${JSON.stringify([...(framework === 'vanilla' ? [] : [framework === 'react-ts' ? 'src/starter.tsx' : 'src/starter.ts']), ...(subscription ? ['src/modules.js'] : [])])},
	outdir: 'dist/src',
	bundle: true,
	format: 'esm',
	target: 'es2022',
	define: {
		'process.env.NODE_ENV': '"production"',${
			framework === 'vue-ts'
				? `
		__VUE_OPTIONS_API__: 'false',
		__VUE_PROD_DEVTOOLS__: 'false',
		__VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',`
				: ''
		}
	},
})
`
	return `import { copyFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'

// Only extension assets ship. Add new runtime files to this list.
const files = ${json(paths)}${locales}
for (const file of files) {
	const target = join('dist', file)
	await mkdir(dirname(target), { recursive: true })
	await copyFile(file, target)
}
${worker}${bundle}`
}

// Keep Dojo's browser matrix, package upload and separate evidence workflow.
// A sibling browser directory can still contain a plain Dojo scaffold.
export function starterWorkflow(source: string) {
	const step = '      - name: Package (reproducible zip)'
	const command = `extenshi" package "\${{ matrix.dir }}"`
	const checkout = '      - uses: actions/checkout@v4\n'
	if (!source.includes(step) || !source.includes(command) || !source.includes(checkout))
		throw new UserError('This verification workflow is incompatible with a dist build.')
	return source
		.replace(
			checkout,
			source.includes('persist-credentials: false')
				? checkout
				: `${checkout}        with:\n          persist-credentials: false\n`,
		)
		.replace(
			step,
			`      - name: Build the selected extension
        if: steps.tools.outputs.ready == 'true'
        working-directory: \${{ matrix.dir }}
        env:
          SOURCE_DIR: \${{ matrix.dir }}
        run: |
          if [ "$SOURCE_DIR" = "." ] || [ -f build.mjs ]; then
            if [ -f package.json ]; then
              if [ -f package-lock.json ]; then npm ci --ignore-scripts; else npm install --ignore-scripts; fi
            fi
            npm run build
            echo "PACKAGE_DIR=$SOURCE_DIR/dist" >> "$GITHUB_ENV"
          else
            echo "PACKAGE_DIR=$SOURCE_DIR" >> "$GITHUB_ENV"
          fi
${step}`,
		)
		.replace(command, 'extenshi" package "$PACKAGE_DIR"')
}
