/** Local evidence only. Keep report references per draft because the shared
 * Build Map journal rotates and only accepts packaged artifacts. */
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { extensionTestsFileSchema, type TestCellResult, testCellResultSchema } from '@extenshi/contracts'
import { z } from 'zod'
import { readMapState, resolveMapHome } from './build-map-store.js'

const sha = (data: string) => createHash('sha256').update(data).digest('hex')
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const id = z.string().regex(/^scn-[a-f0-9]{8}$/)
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}'
const draftPattern = new RegExp(`^\\.extenshi/regressions/${uuid}/extenshi\\.tests\\.regression\\.json$`)
const reportPattern = new RegExp(`^\\.extenshi/test-results/${uuid}/report\\.json$`)
const receiptPattern = new RegExp(`^run-[0-9]{13}-${uuid}\\.json$`)
const source = z.object({
	source: z.enum(['file', 'feedback', 'uninstall', 'complaint']),
	index: z.number().int().min(1).max(80),
	version: z
		.string()
		.max(40)
		.regex(/^\d+(?:\.\d+){0,3}$/)
		.optional(),
	scenario: id.optional(),
	check: z.enum(['page-render', 'control-change', 'control-errors']).optional(),
})
const summary = z.object({
	status: z.literal('drafted'),
	sha256: digest,
	scenarioPath: z.string(),
	links: z.array(source).max(80),
})
const reference = z.object({
	report: z.string().regex(reportPattern),
	reportHash: digest,
	scenarioHash: digest,
	only: z.array(id).max(100),
})
type Reference = z.infer<typeof reference>
const receipt = reference.extend({ summaryHash: digest })
const mapRun = reference.extend({ checkout: digest, mode: z.literal('run'), scenario: z.string() })
const expectation = {
	'page-render': 'expectRendered',
	'control-change': 'expectChanged',
	'control-errors': 'expectNoConsoleError',
} as const
const maxRuns = 20
const invalid = () => new Error('Regression draft or report is missing or changed.')

async function read(root: string, relative: string, max = 512 * 1024) {
	const file = path.join(root, relative)
	const info = await lstat(file)
	if (!info.isFile() || info.size > max || (await realpath(file)) !== file) throw invalid()
	return readFile(file, 'utf8')
}

async function draft(cwd: string, scenarioPath: string) {
	const root = await realpath(cwd)
	const file = path
		.relative(root, await realpath(path.resolve(cwd, scenarioPath)))
		.split(path.sep)
		.join('/')
	if (!draftPattern.test(file)) throw invalid()
	const dir = path.posix.dirname(file)
	const bytes = await read(root, file)
	const metadata = await read(root, `${dir}/summary.json`)
	const doc = extensionTestsFileSchema.parse(JSON.parse(bytes))
	const info = summary.parse(JSON.parse(metadata))
	if (
		info.scenarioPath !== file ||
		doc.provenance.source !== 'draft' ||
		!doc.provenance.generator?.endsWith(' generate_regression_tests')
	)
		throw invalid()
	const cases = doc.scenarios.map((s) => {
		const links = info.links.filter((l) => l.scenario === s.id)
		const check = links[0]?.check
		if (!check || links.some((l) => l.check !== check)) throw invalid()
		return {
			scenario: s.id,
			check,
			expect: expectation[check],
			sources: links.map(({ source, index, version }) => ({ source, index, version })),
		}
	})
	const scenarioHash = sha(bytes)
	const summaryHash = sha(metadata)
	const binding = sha(scenarioHash + summaryHash)
	const names = await readdir(path.join(root, dir))
	// Older M4.2 drafts have no binding file. Their report digests still have to match.
	if (names.includes('history.sha256') && (await read(root, `${dir}/history.sha256`, 64)) !== binding)
		throw invalid()
	return {
		root,
		file,
		dir,
		scenarioHash,
		summaryHash,
		binding,
		cases,
		names,
		originalBuild: info.sha256,
		doc,
	}
}
type Draft = Awaited<ReturnType<typeof draft>>

// The paired runner accepts one generated check. Reuse the same digest
// verification as history, keeping local labels out of the returned evidence.
export async function pairDraft(cwd: string, scenarioPath: string) {
	const { doc, cases, scenarioHash, originalBuild } = await draft(cwd, scenarioPath)
	const scenario = doc.scenarios[0]
	if (cases.length !== 1 || !scenario || doc.setup.length) throw invalid()
	const check = cases[0].check
	const clicks = scenario.steps.flatMap((s) => ('clickControl' in s ? [s.clickControl] : []))
	const allowed = new Set(['waitSettle', 'expectNoConsoleError', 'screenshot', cases[0].expect])
	if (check !== 'page-render') allowed.add('clickControl')
	if (
		clicks.length !== (check === 'page-render' ? 0 : 1) ||
		scenario.steps.some((s) => !allowed.has(Object.keys(s)[0]))
	)
		throw invalid()
	return { check, scenarioHash, originalBuild, surface: scenario.open, label: clicks[0] }
}

export async function bindRegressionDraft(cwd: string, result: unknown) {
	const parsed = z.object({ scenarioPath: z.string() }).safeParse(result)
	if (!parsed.success) return result
	const d = await draft(cwd, parsed.data.scenarioPath)
	await writeFile(path.join(d.root, d.dir, 'history.sha256'), d.binding, { flag: 'wx', mode: 0o600 })
	return result
}

// An action that failed before the expected observation, an unrelated console
// error, and an unavailable browser are not proof of the reported symptom.
function observe(s: TestCellResult['scenarios'][number], expect: string) {
	const step = s.steps.find((t) => t.type === expect)
	const observation = { scenarioStatus: s.status, step: step?.index, stepStatus: step?.status }
	const inconclusive = (reason: string) => ({ ...observation, status: 'inconclusive', reason })
	if (
		s.open?.status !== 'passed' ||
		!step ||
		s.steps.some((t) => t.index < step.index && t.status !== 'passed')
	)
		return inconclusive('prerequisite-not-met')
	if (step.method === 'timeout' || step.method === 'refused') return inconclusive(step.method)
	if (expect !== 'expectRendered') {
		const click = s.steps.find((t) => t.type === 'clickControl' && t.index < step.index)
		if (click?.observed?.matches !== 1 || click.observed.match !== 'exact')
			return inconclusive('control-not-unique-or-changed')
	}
	if (s.status === 'passed' && step.status === 'passed') return { ...observation, status: 'not-reproduced' }
	if (s.status !== 'failed' || step.status !== 'failed')
		return inconclusive('check-incomplete-or-other-failure')
	// Driver exceptions can also be marked failed. Require an actual observation.
	const measured =
		expect === 'expectRendered'
			? typeof step.observed?.chars === 'number' && typeof step.observed.nodes === 'number'
			: expect === 'expectChanged'
				? typeof step.observed?.changedPixels === 'number' ||
					step.artifacts?.some((a) => a.endsWith('-diff-before'))
				: typeof step.observed?.errors === 'number' && step.observed.errors > 0
	return measured ? { ...observation, status: 'reproduced' } : inconclusive('missing-measurement')
}

async function observation(d: Draft, ref: Reference) {
	const bytes = await read(d.root, ref.report, 8 * 1024 * 1024)
	if (sha(bytes) !== ref.reportHash || ref.scenarioHash !== d.scenarioHash) throw invalid()
	const r = testCellResultSchema.parse(JSON.parse(bytes))
	if (
		r.scenarioFile.sha256 !== d.scenarioHash ||
		r.scenarioFile.provenance !== 'draft' ||
		r.run.trust !== 'untrusted' ||
		r.cell.engine !== r.browser
	)
		throw invalid()
	const selected = d.cases.filter((c) => !ref.only.length || ref.only.includes(c.scenario))
	const results = selected.map((c) => {
		const item = r.scenarios.find((s) => s.id === c.scenario)
		if (!item) throw invalid()
		return { scenario: c.scenario, ...observe(item, c.expect) }
	})
	const version = (v?: string | null) => (v && /^[0-9]+(?:\.[0-9]+){0,5}$/.test(v) ? v : undefined)
	const browserVersion = version(r.cell.version)
	return {
		at: r.run.startedAt,
		report: ref.report,
		reportHash: ref.reportHash,
		sha256: r.sha256,
		extensionVersion: version(r.package.version),
		browser: z.enum(['chromium', 'edge', 'firefox']).parse(r.browser),
		browserVersion,
		channel: z
			.enum(['stable', 'beta', 'dev', 'canary', 'esr', 'nightly', 'devedition', 'unknown'])
			.catch('unknown')
			.parse(r.cell.channel),
		environment: browserVersion ? sha(JSON.stringify([r.cell, r.run.isolation])) : undefined,
		selectionOnly: ref.only.length > 0,
		results,
	}
}

// Include recent CLI and pre-M4.3 MCP runs, scoped to this checkout and exact
// draft. The same report can also have a durable receipt, so key by path.
async function mapReferences(d: Draft) {
	const { home } = await resolveMapHome(d.root)
	const { state } = await readMapState(home)
	const refs = new Map<string, Reference>()
	for (const entry of state.evidence.matrix ?? []) {
		const row = mapRun.safeParse((entry as { browserRun?: unknown }).browserRun)
		if (
			row.success &&
			row.data.checkout === sha(d.root) &&
			row.data.scenario === d.file &&
			row.data.scenarioHash === d.scenarioHash
		)
			refs.set(row.data.report, row.data)
	}
	return refs
}

async function history(d: Draft, limit: number, scenarioId?: string, current?: Reference) {
	const refs = await mapReferences(d).catch(() => new Map<string, Reference>())
	const files = d.names
		.filter((n) => receiptPattern.test(n))
		.sort()
		.reverse()
	let unavailable = 0
	for (const file of files.slice(0, maxRuns)) {
		try {
			const ref = receipt.parse(JSON.parse(await read(d.root, `${d.dir}/${file}`, 16384)))
			if (ref.summaryHash !== d.summaryHash || ref.scenarioHash !== d.scenarioHash) throw invalid()
			refs.set(ref.report, ref)
		} catch {
			unavailable++
		}
	}
	if (current) refs.set(current.report, current)
	const cases = d.cases.filter((c) => !scenarioId || c.scenario === scenarioId)
	if (!cases.length) throw invalid()
	const runs: Awaited<ReturnType<typeof observation>>[] = []
	for (const ref of refs.values()) {
		if (scenarioId && ref.only.length && !ref.only.includes(scenarioId)) continue
		try {
			const run = await observation(d, ref)
			if (scenarioId) run.results = run.results.filter((r) => r.scenario === scenarioId)
			runs.push(run)
		} catch {
			if (current?.report === ref.report) throw invalid()
			unavailable++
		}
	}
	runs.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
	const visible = current ? runs.filter((r) => r.report === current.report) : runs.slice(0, limit)
	return {
		scenarioPath: d.file,
		scenarioHash: d.scenarioHash,
		originalBuild: d.originalBuild,
		cases,
		unavailable,
		truncated: files.length > maxRuns || runs.length > visible.length,
		runs: visible.map((run) => ({
			...run,
			results: run.results.map((item) => {
				if (item.status === 'inconclusive' || !run.environment) return item
				for (const previous of runs) {
					if (previous.environment !== run.environment || Date.parse(previous.at) >= Date.parse(run.at))
						continue
					const before = previous.results.find((r) => r.scenario === item.scenario)
					if (!before || before.status === 'inconclusive') continue
					const changed = previous.sha256 !== run.sha256
					const change =
						before.status === item.status
							? 'unchanged'
							: !changed
								? 'inconsistent'
								: item.status === 'reproduced'
									? 'regressed'
									: 'passed-after-failure'
					return {
						...item,
						change,
						previous: {
							report: previous.report,
							sha256: previous.sha256,
							at: previous.at,
							status: before.status,
						},
					}
				}
				return item
			}),
		})),
		limits: [
			'Local observations only. Compare the same draft and browser environment. A passing rerun does not prove a fix.',
			'Only the latest 20 saved references and recent matching Build Map reports are checked.',
		],
	}
}

export async function getRegressionHistory(
	cwd: string,
	scenarioPath: string,
	limit: number,
	scenarioId?: string,
) {
	return history(await draft(cwd, scenarioPath), limit, scenarioId)
}

export async function recordRegressionRun(
	cwd: string,
	scenarioPath: string,
	result: TestCellResult,
	report: string,
	only: string[] = [],
) {
	if (path.basename(scenarioPath) !== 'extenshi.tests.regression.json') return undefined
	const d = await draft(cwd, scenarioPath)
	const ref = receipt.parse({
		report,
		reportHash: sha(`${JSON.stringify(result, null, 2)}\n`),
		scenarioHash: result.scenarioFile.sha256,
		summaryHash: d.summaryHash,
		only,
	})
	const view = await history(d, 1, undefined, ref)
	const name = `run-${Date.now()}-${path.basename(path.dirname(report))}.json`
	await writeFile(path.join(d.root, d.dir, name), JSON.stringify(ref), { flag: 'wx', mode: 0o600 })
	return { recorded: true, ...view }
}
