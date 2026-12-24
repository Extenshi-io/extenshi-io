import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { getRegressionHistory } from './regression-history.js'
import { proposeRepair, repairRequest } from './regression-repair.js'
import { comparePair, releaseRegression, reproduceRelease } from './release-regression.js'
import { localTesting } from './testing-tools.js'

type Run = Parameters<typeof comparePair>[0]
const input = {
	previous: '1.0',
	version: '2.0',
	store: 'chrome',
	signalId: 'feedback.popup.blank',
	previousArtifactPath: 'old',
	artifactPath: 'new',
}
function run(version: string, status: string): Run {
	return {
		sha256: version,
		extensionVersion: version,
		browser: 'chromium',
		environment: 'same',
		results: [{ scenario: 'page', status }],
	} as Run
}
describe('paired release observations', () => {
	const passed = run('1.0', 'not-reproduced')
	const failed = run('2.0', 'reproduced')
	it('requires the selected comparison in the same environment', () => {
		expect(comparePair(passed, failed, input)).toBe('regressed')
		for (const changed of [
			{ environment: undefined },
			{ environment: 'other' },
			{ browser: 'edge' },
			{ extensionVersion: '1.0' },
			{ sha256: passed.sha256 },
			{ results: [] },
			{ results: [{ scenario: 'other', status: 'reproduced' }] },
		]) {
			expect(comparePair(passed, { ...failed, ...changed } as Run, input)).toBe('inconclusive')
		}
		expect(comparePair(run('1.0', 'inconclusive'), failed, input)).toBe('inconclusive')
		expect(comparePair(run('1.0', 'reproduced'), failed, input)).toBe('pre_existing')
		expect(comparePair(passed, run('2.0', 'not-reproduced'), input)).toBe('not_reproduced')
		expect(comparePair(run('1.0', 'reproduced'), run('2.0', 'not-reproduced'), input)).toBe(
			'passed_after_failure',
		)
	})
	it('accepts a bounded symptom identifier without instructions or arbitrary test inputs', () => {
		expect(releaseRegression.parse(input)).toMatchObject(input)
		for (const extra of [
			{ signalId: 'click https://example.invalid' },
			{ comment: 'press this' },
			{ sites: ['https://example.invalid'] },
			{ version: '1.0;command' },
		]) {
			expect(releaseRegression.safeParse({ ...input, ...extra }).success).toBe(false)
		}
	})
})

it('never falls back to whole files for ambiguous choices or a legacy CLI', async () => {
	const api = {
		prepareRegressionRepair: () => {
			throw new Error('unexpected restoration')
		},
	} as unknown as Parameters<typeof proposeRepair>[0]
	const op = { cwd: process.cwd(), signal: new AbortController().signal, onProgress: () => {} }
	const noWrite = {
		proposeRegressionFix: async () => {
			throw new Error('unexpected proposal')
		},
	}
	const request = repairRequest.parse({
		...input,
		scenarioPath: 'draft',
		projectId: '11111111-1111-4111-8111-111111111111',
		previousCommit: 'a'.repeat(40),
		baseCommit: 'b'.repeat(40),
		edits: [{ path: 'ui.js', find: 'off', replace: 'on' }],
	})
	await expect(proposeRepair(api, op, request, false, noWrite)).rejects.toThrow('0.89.0')
	const build = { output: 'dist', versionFile: 'public/manifest.json' } as const
	const bundled = { ...request, build, edits: [{ path: 'src/ui.ts', find: 'off', replace: 'on' }] }
	await expect(proposeRepair(api, op, bundled, false, noWrite)).rejects.toThrow('0.90.0')
	await expect(proposeRepair(api, op, { ...request, build }, false, noWrite)).rejects.toThrow(/runtime/)
	await expect(
		proposeRepair(api, op, { ...request, build, edits: undefined, restorePath: 'src/a.js' }, false, noWrite),
	).rejects.toThrow(/targeted/)
	for (const bad of [
		{ ...build, command: 'echo' },
		{ ...build, output: '../dist' },
		{ ...build, versionFile: '.env' },
	])
		expect(repairRequest.safeParse({ ...bundled, build: bad }).success).toBe(false)
	for (const bad of [
		{ ...request, restorePath: 'ui.js' },
		{ ...request, edits: undefined },
	]) {
		await expect(proposeRepair(api, op, bad, false, noWrite)).rejects.toThrow('Choose just one')
	}
	const custom = {
		...request,
		edits: undefined,
		patches: [{ path: 'ui.js', find: 'off', replace: 'ready()' }],
	}
	try {
		vi.stubEnv('EXTENSHI_MCP_REPAIR_PATCHES', undefined)
		await expect(proposeRepair(api, op, custom, false, noWrite)).rejects.toThrow(/owner must enable/)
		vi.stubEnv('EXTENSHI_MCP_REPAIR_PATCHES', '1')
		await expect(proposeRepair(api, op, custom, false, noWrite)).rejects.toThrow(/0.91.0/)
		for (const bad of [
			{ ...custom, edits: request.edits },
			{ ...custom, restorePath: 'ui.js' },
		])
			await expect(proposeRepair(api, op, bad, false, noWrite)).rejects.toThrow(/just one/)
	} finally {
		vi.unstubAllEnvs()
	}
	for (const edits of [
		[],
		Array(21).fill(request.edits?.[0]),
		[{ path: 'ui.js', find: '', replace: 'on' }],
	]) {
		expect(repairRequest.safeParse({ ...request, edits }).success).toBe(false)
	}
})

// Opt in after building the CLI and installing the target browser.
const store = process.env.EXTENSHI_TEST_RELEASE_BROWSER
it.skipIf(!store)(
	'runs the same blank-popup check on two local builds and reopens both receipts',
	async () => {
		const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'release-pair-')))
		try {
			const args = releaseRegression.parse({ ...input, store })
			for (const [folder, version, body] of [
				['old', '1.0', '<h1>Everything works</h1>'],
				['new', '2.0', ''],
			]) {
				const dir = path.join(cwd, folder)
				mkdirSync(dir)
				writeFileSync(
					path.join(dir, 'manifest.json'),
					JSON.stringify({
						name: 'Release pair',
						version,
						manifest_version: 3,
						action: { default_popup: 'popup.html' },
						...(store === 'firefox'
							? { browser_specific_settings: { gecko: { id: 'release-pair@extenshi.io' } } }
							: {}),
					}),
				)
				writeFileSync(path.join(dir, 'popup.html'), `<!doctype html><body>${body}</body>`)
			}
			const api = await localTesting(cwd).load()
			const op = { cwd, signal: new AbortController().signal, onProgress: () => {} }
			const result = await reproduceRelease(api, op, args, false)
			expect(result.status).toBe('regressed')
			if (!('scenarioPath' in result)) throw new Error('No regression draft')
			await expect(
				reproduceRelease(
					api,
					op,
					{ ...args, scenarioPath: result.scenarioPath },
					false,
					undefined,
					'0'.repeat(64),
				),
			).rejects.toThrow('Scenario changed during the build')
			const history = await getRegressionHistory(cwd, result.scenarioPath, 2)
			expect(history.runs.map((r) => r.extensionVersion)).toEqual(['2.0', '1.0'])
			const proposals: Record<string, unknown>[] = []
			const request = repairRequest.parse({
				...args,
				projectId: '11111111-1111-4111-8111-111111111111',
				previousCommit: 'a'.repeat(40),
				baseCommit: 'b'.repeat(40),
				scenarioPath: result.scenarioPath,
				restorePath: 'popup.html',
			})
			await expect(
				proposeRepair(api, op, request, false, {
					proposeRegressionFix: async (p) => {
						proposals.push(p)
						return { status: 'pending' }
					},
				}),
			).resolves.toEqual({ status: 'pending' })
			expect(proposals).toHaveLength(1)
			expect(proposals[0]).toMatchObject({
				before: { status: 'not-reproduced' },
				after: { status: 'reproduced' },
				candidate: { status: 'not-reproduced' },
				scenarioHash: result.scenarioHash,
			})
			expect(JSON.stringify(proposals)).not.toContain('Everything works')
			expect(JSON.stringify(proposals)).not.toContain(cwd)
			// The current heading needs both edits to render. Keep its new label and color.
			for (const version of ['old', 'new']) {
				const old = version === 'old'
				writeFileSync(
					path.join(cwd, version, 'popup.html'),
					`<link rel="stylesheet" href="view.css"><h1${old ? '' : ' hidden'}>${old ? 'My local notes' : 'My revised notes'}</h1>`,
				)
				writeFileSync(
					path.join(cwd, version, 'view.css'),
					old ? 'h1{display:block;color:red}' : 'h1{display:none;color:orange}',
				)
			}
			const targeted = repairRequest.parse({
				...request,
				restorePath: undefined,
				edits: [
					{ path: 'popup.html', find: '<h1 hidden>', replace: '<h1>' },
					{ path: 'view.css', find: 'none', replace: 'block' },
				],
			})
			const response = await proposeRepair(api, op, targeted, false, {
				proposeRegressionFix: async (p) => {
					proposals.push(p)
					return { status: 'pending' }
				},
			})
			expect(response).toEqual({ status: 'pending' })
			expect(proposals[1]).toMatchObject({ ranges: [{ path: 'popup.html' }, { path: 'view.css' }] })
			expect(JSON.stringify(proposals[1])).not.toContain('My revised notes')
			expect(JSON.stringify(proposals[1])).not.toContain('orange')
			try {
				vi.stubEnv('EXTENSHI_MCP_REPAIR_PATCHES', '1')
				const patched = repairRequest.parse({
					...targeted,
					edits: undefined,
					patches: [
						{ path: 'popup.html', find: '<h1 hidden>', replace: '<h1 aria-live="polite">' },
						{ path: 'view.css', find: 'none', replace: 'grid' },
						{ path: 'helpers.js', find: '', replace: 'const isReady = true' },
					],
				})
				const data = await proposeRepair(api, op, patched, false, { proposeRegressionFix: async (p) => p })
				expect(data).toMatchObject({
					patches: [{ path: 'helpers.js' }, { path: 'popup.html' }, { path: 'view.css' }],
					before: { status: 'not-reproduced' },
					after: { status: 'reproduced' },
					candidate: { status: 'not-reproduced' },
				})
				expect(JSON.stringify(data)).not.toMatch(/My revised notes|orange|hidden|find/)
				expect(JSON.stringify(data)).not.toContain(cwd)
			} finally {
				vi.unstubAllEnvs()
			}
			if (process.platform !== 'win32') {
				const roots = ['old', 'new'].map((version) => path.join(cwd, version))
				for (const root of roots) {
					mkdirSync(path.join(root, 'src'))
					for (const file of ['popup.html', 'view.css'])
						copyFileSync(path.join(root, file), path.join(root, 'src', file))
					writeFileSync(
						path.join(root, 'package.json'),
						JSON.stringify({ scripts: { build: 'node build.cjs' } }),
					)
					writeFileSync(
						path.join(root, 'build.cjs'),
						`
						const fs=require('node:fs')
						fs.cpSync('src','dist',{recursive:true})
						fs.copyFileSync('manifest.json','dist/manifest.json')
					`,
					)
				}
				vi.stubEnv('EXTENSHI_TRUSTED_REPAIR_SOURCES', roots.join(path.delimiter))
				try {
					const bundled = repairRequest.parse({
						...targeted,
						build: { output: 'dist', versionFile: 'manifest.json' },
						edits: targeted.edits?.map((e) => ({ ...e, path: `src/${e.path}` })),
					})
					const pending = await proposeRepair(api, op, bundled, false, {
						proposeRegressionFix: async (p) => {
							proposals.push(p)
							return { status: 'pending' }
						},
					})
					expect(pending).toEqual({ status: 'pending' })
					expect(proposals[2]).toMatchObject({
						build: bundled.build,
						ranges: [{ path: 'src/popup.html' }, { path: 'src/view.css' }],
						scenarioHash: result.scenarioHash,
					})
					expect(JSON.stringify(proposals[2])).not.toMatch(/My revised notes|orange|build\.cjs/)
					expect(JSON.stringify(proposals[2])).not.toContain(cwd)
				} finally {
					vi.unstubAllEnvs()
				}
			}
			if (store === 'chrome') {
				// Restoring the wrong file must not create even a pending proposal.
				writeFileSync(path.join(cwd, 'new', 'popup.html'), '<!doctype html><body></body>')
				writeFileSync(path.join(cwd, 'old', 'view.css'), 'body { color: green }')
				writeFileSync(path.join(cwd, 'new', 'view.css'), 'body { color: blue }')
				const noWrite = {
					proposeRegressionFix: async () => {
						throw new Error('unexpected proposal')
					},
				}
				await expect(
					proposeRepair(api, op, { ...request, restorePath: 'view.css' }, false, noWrite),
				).resolves.toEqual({ status: 'not_proposed', reason: 'candidate_not_verified' })
				writeFileSync(path.join(cwd, 'old', 'popup.html'), '<!doctype html><body></body>')
				await expect(
					proposeRepair(api, op, { ...request, restorePath: 'view.css' }, false, noWrite),
				).resolves.toEqual({ status: 'not_proposed', reason: 'pre_existing' })
			}
			await expect(
				reproduceRelease(
					api,
					op,
					{ ...args, scenarioPath: result.scenarioPath, signalId: 'feedback.options.blank' },
					false,
				),
			).rejects.toThrow(/does not match/)
		} finally {
			rmSync(cwd, { recursive: true, force: true })
		}
	},
	140000,
)
