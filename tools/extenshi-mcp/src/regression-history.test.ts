import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type TestCellResult, testCellResultSchema } from '@extenshi/contracts'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { recordBrowserRun } from './build-map-runs.js'
import { bindRegressionDraft, getRegressionHistory, recordRegressionRun } from './regression-history.js'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const scenarioPath = `.extenshi/regressions/${randomUUID()}/extenshi.tests.regression.json`
const first = 'scn-00000001'
const second = 'scn-00000002'
const doc = JSON.stringify({
	format: 'extenshi.tests',
	version: 1,
	provenance: { source: 'draft', generator: '@extenshi/cli 0.79.0 generate_regression_tests' },
	scenarios: [first, second].map((id, i) => ({
		id,
		title: 'private',
		open: i ? 'options' : 'popup',
		evidence: { source: 'manifest', quote: 'private' },
		steps: [{ waitSettle: true }, { expectRendered: true }],
	})),
})
let cwd: string
let dir: string
let time: number
beforeEach(async () => {
	cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'regression-history-')))
	time = Date.now()
	dir = path.dirname(path.join(cwd, scenarioPath))
	fs.mkdirSync(dir, { recursive: true })
	fs.writeFileSync(path.join(cwd, scenarioPath), doc)
	fs.writeFileSync(
		path.join(dir, 'summary.json'),
		JSON.stringify({
			status: 'drafted',
			scenarioPath,
			sha256: sha('broken'),
			links: [first, second, first].map((scenario, i) => ({
				scenario,
				index: i + 1,
				source: 'feedback',
				version: '1.0',
				check: 'page-render',
				comment: 'private',
			})),
		}),
	)
	await bindRegressionDraft(cwd, { scenarioPath })
})
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }))

function report(build: string, status: 'failed' | 'passed' | 'error', version = '156.1') {
	const secondStatus = 'passed'
	const r: TestCellResult = testCellResultSchema.parse({
		format: 'extenshi.test-cell',
		version: 1,
		generator: { name: '@extenshi/cli', version: '0.79.0' },
		browser: 'chromium',
		status,
		sha256: sha(build),
		key: 'chrome-156-stable',
		cell: {
			browser: 'chrome',
			engine: 'chromium',
			version,
			major: 156,
			channel: 'stable',
			channelSource: 'detected',
			build: 'installed',
			driver: 'playwright',
			headless: true,
			platform: { os: 'linux', arch: 'x64' },
		},
		package: { source: 'zip', file: 'private.zip', version: '1.0' },
		scenarioFile: {
			file: path.basename(scenarioPath),
			sha256: sha(doc),
			format: 'extenshi.tests',
			version: 1,
			provenance: 'draft',
		},
		run: {
			trust: 'untrusted',
			isolation: 'storage',
			startedAt: new Date(time++).toISOString(),
			durationMs: 1,
		},
		preflight: [],
		setup: [],
		artifacts: [],
		limits: [],
		limitCodes: [],
		warnings: ['private'],
		notice: 'private',
		summary: {
			total: 2,
			passed: status === 'passed' ? 2 : 1,
			failed: Number(status === 'failed'),
			error: Number(status === 'error'),
			skipped: 0,
			unsupported: 0,
		},
		scenarios: [first, second].map((id, i) => ({
			id,
			status: i ? secondStatus : status,
			title: 'private',
			origin: 'draft',
			durationMs: 1,
			open: { status: 'passed', target: i ? 'options' : 'popup', durationMs: 0 },
			steps: [
				{ index: 0, type: 'waitSettle', status: 'passed', durationMs: 0 },
				{
					index: 1,
					type: 'expectRendered',
					status: i ? secondStatus : status,
					durationMs: 1,
					detail: 'private',
					observed: { text: 'private', chars: 0, nodes: 1 },
				},
			],
		})),
	})
	return r
}

async function save(r: TestCellResult, only: string[] = []) {
	const file = `.extenshi/test-results/${randomUUID()}/report.json`
	const abs = path.join(cwd, file)
	fs.mkdirSync(path.dirname(abs), { recursive: true })
	fs.writeFileSync(abs, `${JSON.stringify(r, null, 2)}\n`)
	const result = await recordRegressionRun(cwd, scenarioPath, r, file, only)
	return { abs, file, result }
}

describe('regression history', () => {
	it('compares builds per scenario, keeps anonymous source links and finds regressions after a fix', async () => {
		expect((await getRegressionHistory(cwd, scenarioPath, 5)).runs).toEqual([])
		const broken = await save(report('broken', 'failed'))
		await save(report('fixed', 'error'))
		const fixed = await save(report('fixed', 'passed'))
		expect(fixed.result?.runs[0].results).toMatchObject([
			{
				status: 'not-reproduced',
				change: 'passed-after-failure',
				previous: { sha256: sha('broken'), report: broken.file },
			},
			{ status: 'not-reproduced', change: 'unchanged' },
		])
		await save(report('new', 'failed'))
		const history = await getRegressionHistory(cwd, scenarioPath, 5, first)
		expect(history.cases[0].sources).toHaveLength(2)
		expect(history.runs.map((r) => r.results[0].status)).toEqual([
			'reproduced',
			'not-reproduced',
			'inconclusive',
			'reproduced',
		])
		expect(history.runs[0].results[0]).toMatchObject({ change: 'regressed' })
		expect(JSON.stringify(history)).not.toContain('private')
	})
	it('keeps selection, browser version, same-build flakiness and failures before the expectation separate', async () => {
		await save(report('a', 'failed'), [first])
		const other = await save(report('b', 'passed', '156.2'))
		expect(other.result?.runs[0].results[0]).not.toHaveProperty('change')
		const flake = await save(report('a', 'passed'), [first])
		expect(flake.result?.runs[0].results).toMatchObject([{ change: 'inconsistent' }])
		expect((await getRegressionHistory(cwd, scenarioPath, 5, second)).runs).toHaveLength(1)
		const stopped = report('c', 'failed')
		stopped.scenarios[0].steps[0].status = 'failed'
		const r = await save(stopped)
		expect(r.result?.runs[0].results[0].status).toBe('inconclusive')
	})
	it('does not turn a deadline or a driver exception into a reproduction', async () => {
		const timeout = report('a', 'failed')
		timeout.scenarios[0].steps[1].method = 'timeout'
		const firstRun = await save(timeout)
		expect(firstRun.result?.runs[0].results[0]).toMatchObject({ status: 'inconclusive', reason: 'timeout' })
		const error = report('b', 'failed')
		delete error.scenarios[0].steps[1].observed
		const next = await save(error)
		expect(next.result?.runs[0].results[0]).toMatchObject({
			status: 'inconclusive',
			reason: 'missing-measurement',
		})
	})
	it('finds older CLI reports through the Build Map without double-counting an MCP run', async () => {
		fs.unlinkSync(path.join(dir, 'history.sha256'))
		fs.writeFileSync(path.join(cwd, 'build.zip'), 'broken')
		const r = report('broken', 'failed')
		await recordBrowserRun(cwd, 'local', r, { artifactPath: 'build.zip', scenarioPath })
		const agentReport = report('broken', 'failed')
		const { file } = await save(agentReport)
		await recordBrowserRun(cwd, 'agent', agentReport, {
			artifactPath: 'build.zip',
			scenarioPath,
			reportPath: file,
		})
		expect((await getRegressionHistory(cwd, scenarioPath, 5)).runs).toHaveLength(2)
	})
	it('ignores a missing, edited or symlinked report and rejects edited source links or scenarios', async () => {
		const a = await save(report('a', 'failed'))
		const b = await save(report('b', 'passed'))
		const c = await save(report('c', 'passed'))
		fs.unlinkSync(a.abs)
		fs.writeFileSync(b.abs, 'private')
		fs.renameSync(c.abs, `${c.abs}.old`)
		fs.symlinkSync(`${c.abs}.old`, c.abs)
		expect(await getRegressionHistory(cwd, scenarioPath, 5)).toMatchObject({ runs: [], unavailable: 3 })
		const file = path.join(dir, 'summary.json')
		const raw = fs.readFileSync(file)
		fs.appendFileSync(file, ' ')
		await expect(getRegressionHistory(cwd, scenarioPath, 5)).rejects.toThrow()
		fs.writeFileSync(file, raw)
		fs.appendFileSync(path.join(cwd, scenarioPath), ' ')
		await expect(getRegressionHistory(cwd, scenarioPath, 5)).rejects.toThrow()
	})
})
