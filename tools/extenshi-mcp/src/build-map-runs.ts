/**
 * Local browser evidence shares the report_build_step journal and lock. An
 * observation never ticks off a checklist task, claims CI or contacts Dojo.
 * Mirrored in @extenshi/mcp so a map is readable without a CLI installation.
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
	appendBuildEvidence,
	appendBuildLog,
	type BuildEvidence,
	type BuildMapState,
	type BuildSettings,
} from '@extenshi/contracts'
import { z } from 'zod'
import { MAP_DIR, projectCheckouts, resolveMapHome, updateMapState } from './build-map-store.js'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const file = z
	.string()
	.min(1)
	.max(2048)
	.refine((p) => !path.isAbsolute(p) && !p.split(/[\\/]/).includes('..'))
const browser = z.enum(['chrome', 'edge', 'firefox'])
const runSchema = z.object({
	checkout: digest,
	source: z.enum(['agent', 'local']),
	mode: z.enum(['package', 'smoke', 'run']),
	browser,
	version: z.string().max(100).nullable(),
	channel: z.string().max(64),
	status: z.enum(['packaged', 'passed', 'failed', 'error', 'incomplete']),
	artifact: file,
	sha256: digest,
	report: file,
	reportHash: digest,
	scenario: file.optional(),
	scenarioHash: digest.optional(),
	only: z.array(z.string().max(64)).max(100),
	skipped: z.number().int().nonnegative(),
	unsupported: z.number().int().nonnegative(),
	// Never include page text, input values, URLs or console output in the journal.
	issues: z
		.array(
			z.object({
				id: z.string().max(64),
				status: z.string().max(24),
				step: z.number().optional(),
				type: z.string().max(64).optional(),
			}),
		)
		.max(10),
})
type Run = z.infer<typeof runSchema>
type Entry = BuildEvidence & { browserRun?: Run }
type Source = Run['source']
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const key = (r: Run) => JSON.stringify([r.checkout, r.browser, r.mode, r.channel, r.version?.split('.')[0]])
const nodeOf = (mode: Run['mode']) => (mode === 'run' ? 'matrix' : 'build')

function relative(root: string, target: string) {
	const rel = path.relative(root, target)
	if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))
		throw new Error('Expected a file inside the project.')
	return rel.split(path.sep).join('/')
}

async function inside(root: string, name: string) {
	const absolute = path.resolve(root, name)
	relative(root, absolute)
	const actual = await realpath(absolute)
	relative(root, actual)
	if (!(await stat(actual)).isFile()) throw new Error('Expected a regular file.')
	return actual
}

// A running map polls continuously. Stream the ZIP once and invalidate on
// replacement or write, including a same-size edit with restored mtime.
const hashes = new Map<string, { stamp: string; value: string }>()
async function fileHash(root: string, name: string) {
	const actual = await inside(root, name)
	const info = await stat(actual, { bigint: true })
	const stamp = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/')
	const cached = hashes.get(actual)
	if (cached?.stamp === stamp) return cached.value
	const h = createHash('sha256')
	for await (const chunk of createReadStream(actual)) h.update(chunk)
	const value = h.digest('hex')
	if (hashes.size >= 128) hashes.clear()
	hashes.set(actual, { stamp, value })
	return value
}
async function safeDirectory(parent: string, child: string) {
	const dir = path.join(parent, child)
	try {
		await mkdir(dir, { mode: 0o700 })
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
	}
	if (!(await lstat(dir)).isDirectory())
		throw new Error('Map storage must be a directory without symbolic links.')
	return dir
}

async function append(cwd: string, runs: Run[]) {
	const { home } = await resolveMapHome(cwd)
	await safeDirectory(home, MAP_DIR)
	if (!runs.length) throw new Error('Empty package manifest.')
	const rows = runs.map((r) => runSchema.parse(r))
	await updateMapState(home, (state) => {
		const at = new Date().toISOString()
		for (const row of rows) {
			const node = nodeOf(row.mode)
			const entries: Entry[] = state.evidence[node] ?? []
			if (
				entries.some(
					(e) =>
						e.browserRun?.report === row.report &&
						e.browserRun.reportHash === row.reportHash &&
						e.browserRun.checkout === row.checkout &&
						e.browserRun.browser === row.browser,
				)
			)
				continue
			const who = row.source === 'agent' ? 'MCP' : 'CLI'
			const claim = [
				row.browser,
				row.version,
				row.channel === 'unknown' ? '' : row.channel,
				row.mode === 'run' ? 'scenarios' : row.mode,
				row.status,
				row.only.length ? '(selection only)' : '',
				row.sha256.slice(0, 12),
			]
				.filter(Boolean)
				.join(' ')
			const entry: Entry = {
				node,
				t: at,
				basis: 'agent',
				who,
				claim,
				checked: true,
				where: [{ file: row.report, sha256: row.reportHash }],
				browserRun: row,
			}
			state = appendBuildEvidence(appendBuildLog(state, { node, t: at, who, what: claim }), entry)
		}
		return state
	})
	return { step: nodeOf(rows[0].mode), recorded: true }
}

export async function recordPackages(
	cwd: string,
	source: Source,
	manifest: string,
	packages: readonly { browser: string; sha256: string; file: string }[],
) {
	const dir = await realpath(cwd)
	const report = relative(dir, await inside(dir, manifest))
	const reportHash = await fileHash(dir, report)
	const runs: Run[] = []
	for (const item of packages) {
		const artifact = relative(dir, await inside(dir, path.join(path.dirname(report), item.file)))
		if ((await fileHash(dir, artifact)) !== item.sha256)
			throw new Error('Package changed before it could be recorded.')
		runs.push({
			checkout: hash(dir),
			mode: 'package',
			source,
			report,
			reportHash,
			artifact,
			sha256: item.sha256,
			browser: browser.parse(item.browser),
			version: null,
			channel: '',
			status: 'packaged',
			only: [],
			skipped: 0,
			unsupported: 0,
			issues: [],
		})
	}
	return append(dir, runs)
}

// The map also loads on installations without a scenario runner. Only the
// fields used by the local journal cross this boundary.
interface ScenarioReport {
	browser: string
	status: 'passed' | 'failed' | 'incomplete' | 'error'
	sha256: string
	scenarioFile: { sha256: string }
	cell: { version: string | null; channel: string }
	scenarios: { id: string; status: string; steps: { status: string; index: number; type: string }[] }[]
	summary: { skipped: number; unsupported: number }
}
interface Smoke {
	browser: string
	status: 'passed' | 'failed'
	sha256: string
	engine: { browserVersion?: string; channel?: string; releaseChannel?: string }
	checks: { status: string }[]
}

export async function recordBrowserRun(
	cwd: string,
	source: Source,
	result: ScenarioReport | Smoke,
	options: {
		artifactPath: string
		scenarioPath?: string
		only?: string[]
		reportPath?: string
	},
) {
	const dir = await realpath(cwd)
	const scenario = 'scenarios' in result
	let artifact = await inside(dir, options.artifactPath)
	if (artifact.toLowerCase().endsWith('.json')) {
		const index = JSON.parse(await readFile(artifact, 'utf8'))
		const entry = index.packages.find(
			(p: { browser: string; sha256: string }) =>
				p.browser === (result.browser === 'chromium' ? 'chrome' : result.browser) &&
				p.sha256 === result.sha256,
		)
		artifact = await inside(dir, path.resolve(path.dirname(artifact), entry.file))
	}
	if ((await fileHash(dir, artifact)) !== result.sha256) throw new Error('The tested ZIP has changed.')
	const scenarioFile = scenario
		? relative(dir, await inside(dir, options.scenarioPath ?? 'extenshi.tests.json'))
		: undefined
	if (scenario && scenarioFile && (await fileHash(dir, scenarioFile)) !== result.scenarioFile.sha256)
		throw new Error('The scenarios have changed.')
	const json = `${JSON.stringify(result, null, 2)}\n`
	let location = options.reportPath
	if (!location) {
		const base = await safeDirectory(await safeDirectory(dir, MAP_DIR), 'test-results')
		location = path.join(await safeDirectory(base, randomUUID()), 'report.json')
		await writeFile(location, json, { flag: 'wx', mode: 0o600 })
	}
	const report = relative(dir, await inside(dir, location))
	const reportHash = await fileHash(dir, report)
	if (reportHash !== hash(json)) throw new Error('Report does not match the run.')
	const issues = scenario
		? result.scenarios
				.filter((s) => s.status !== 'passed')
				.slice(0, 10)
				.map((s) => {
					const step = s.steps.find((t) => t.status !== 'passed')
					return { id: s.id, status: s.status, step: step?.index, type: step?.type }
				})
		: []
	const row: Run = {
		checkout: hash(dir),
		source,
		mode: scenario ? 'run' : 'smoke',
		browser: browser.parse(result.browser === 'chromium' ? 'chrome' : result.browser),
		artifact: relative(dir, artifact),
		sha256: result.sha256,
		report,
		reportHash,
		status: result.status,
		version: scenario ? result.cell.version : (result.engine.browserVersion ?? null),
		channel: scenario
			? result.cell.channel
			: (result.engine.releaseChannel ?? result.engine.channel ?? 'unknown'),
		scenario: scenarioFile,
		scenarioHash: scenario ? result.scenarioFile.sha256 : undefined,
		only: options.only ?? [],
		skipped: scenario ? result.summary.skipped : result.checks.filter((c) => c.status === 'skipped').length,
		unsupported: scenario ? result.summary.unsupported : 0,
		issues,
	}
	return { ...(await append(dir, [row])), report, reportHash }
}

/** Journal data comes from disk. Ignore unknown or malformed records from other clients. */
export async function browserChecks(
	home: string,
	state: Pick<BuildMapState, 'evidence'>,
	settings: BuildSettings,
	checkouts?: string[],
) {
	const history = ['build', 'matrix']
		.flatMap((node) =>
			(state.evidence[node] ?? []).flatMap((entry: Entry) => {
				const parsed = runSchema.safeParse(entry.browserRun)
				return parsed.success && nodeOf(parsed.data.mode) === node ? [{ ...parsed.data, at: entry.t }] : []
			}),
		)
		.sort((a, b) => b.at.localeCompare(a.at))
	if (!history.length) return undefined
	const targets = browser.options.filter((b) => settings.browsers[b])
	const roots = new Map((checkouts ?? (await projectCheckouts(home))).map((root) => [hash(root), root]))
	const current = new Set<string>()
	const rows: (Run & {
		at: string
		latest: boolean
		reasons: string[]
		eligible: boolean
		previous?: Pick<Run, 'status' | 'sha256'> & { at: string }
	})[] = []
	for (const [index, run] of history.entries()) {
		const root = roots.get(run.checkout)
		const before = history.slice(index + 1).find((r) => key(r) === key(run))
		const latest = !current.has(key(run))
		current.add(key(run))
		const reasons: string[] = []
		if (!targets.includes(run.browser)) reasons.push('outside targets')
		if (!root) reasons.push('checkout missing')
		const bundle = history.find(
			(r) => r.mode === 'package' && r.browser === run.browser && r.checkout === run.checkout,
		)
		if (bundle && bundle.sha256 !== run.sha256) reasons.push('new package')
		if (root && latest) {
			const check = async (file: string, expected: string, label: string) => {
				if ((await fileHash(root, file).catch(() => null)) !== expected) reasons.push(label)
			}
			await check(run.report, run.reportHash, 'report changed or missing')
			await check(run.artifact, run.sha256, 'ZIP changed or missing')
			if (run.mode === 'run') {
				if (run.scenario && run.scenarioHash)
					await check(run.scenario, run.scenarioHash, 'scenarios changed or missing')
				else reasons.push('missing scenarios')
			}
		}
		const eligible =
			latest &&
			!reasons.length &&
			!run.only.length &&
			(run.mode === 'smoke' || !run.skipped) &&
			!run.unsupported &&
			run.status === 'passed'
		rows.push({
			...run,
			latest,
			reasons,
			eligible,
			previous: before && { at: before.at, status: before.status, sha256: before.sha256 },
		})
	}
	const missingFor = (mode: 'run' | 'smoke') =>
		targets.filter((b) => {
			const cells = rows.filter((r) => r.latest && r.mode === mode && r.browser === b)
			return !cells.length || cells.some((r) => !r.eligible)
		})
	return { targets, missing: missingFor('run'), missingSmoke: missingFor('smoke'), rows }
}
