import { randomUUID } from 'node:crypto'
import { UserError } from 'fastmcp'
import { z } from 'zod'
import { recordBrowserRun } from './build-map-runs.js'
import {
	bindRegressionDraft,
	type getRegressionHistory,
	pairDraft,
	recordRegressionRun,
} from './regression-history.js'
import type { TestingApi } from './testing-tools.js'
import { assertInsideWorkspace } from './workspace-path.js'

const file = z.string().min(1).max(1024)
const version = z
	.string()
	.max(40)
	.regex(/^\d+(?:\.\d+){0,3}$/)
export const releaseRegression = z
	.object({
		signalId: z
			.string()
			.regex(
				/^(feedback|uninstall|review)\.(popup|options|general)\.(blank|inactive|error|bug|site_not_working|negative|too_buggy|slows_browser)$/,
			)
			.describe('Complaint ID from monitor_release. No raw feedback.'),
		store: z
			.enum(['chrome', 'edge', 'firefox'])
			.describe('Store being compared. Use individual Firefox builds for manifest drafts.'),
		previous: version.describe('Previous version from the report.'),
		version: version.describe('Selected release version from the report.'),
		previousArtifactPath: file.describe('Trusted local build or ZIP of the earlier version.'),
		artifactPath: file.describe('Trusted local build or ZIP of the selected release.'),
		controlLabel: z
			.string()
			.trim()
			.min(2)
			.max(40)
			.optional()
			.describe(
				'Exact control label independently approved by the operator. Requires EXTENSHI_MCP_INTERACT=1.',
			),
		scenarioPath: file
			.optional()
			.describe('Existing single-scenario regression draft for a symptom that needs manual interpretation.'),
	})
	.strict()
type Args = z.infer<typeof releaseRegression>
type Run = Awaited<ReturnType<typeof getRegressionHistory>>['runs'][number]
export function comparePair(before: Run, after: Run, args: Pick<Args, 'previous' | 'version'>) {
	const a = before.results[0],
		b = after.results[0]
	if (
		!before.environment ||
		before.environment !== after.environment ||
		before.browser !== after.browser ||
		before.sha256 === after.sha256 ||
		before.extensionVersion !== args.previous ||
		after.extensionVersion !== args.version ||
		!a ||
		!b ||
		a.scenario !== b.scenario ||
		a.status === 'inconclusive' ||
		b.status === 'inconclusive'
	)
		return 'inconclusive'
	if (b.status === 'reproduced') return a.status === 'not-reproduced' ? 'regressed' : 'pre_existing'
	return a.status === 'reproduced' ? 'passed_after_failure' : 'not_reproduced'
}

export async function verifyReleaseDraft(cwd: string, scenarioPath: string, args: Args, interact: boolean) {
	const [, surface, symptom] = args.signalId.split('.')
	const scenario = assertInsideWorkspace(scenarioPath, cwd)
	const original = await pairDraft(cwd, scenarioPath).catch(() => {
		throw new UserError('Choose an unchanged, single generated regression scenario.')
	})
	const { check } = original
	const expected =
		symptom === 'blank'
			? 'page-render'
			: symptom === 'inactive'
				? 'control-change'
				: symptom === 'error'
					? 'control-errors'
					: undefined
	if ((surface !== 'general' && original.surface !== surface) || (expected && expected !== check))
		throw new UserError('The selected test does not match the reported symptom or page.')
	if (check !== 'page-render' && (!interact || !args.controlLabel || args.controlLabel !== original.label))
		throw new UserError('Control tests require the exact approved controlLabel and EXTENSHI_MCP_INTERACT=1.')
	return { scenario, original }
}

export async function reproduceRelease(
	api: TestingApi,
	op: Pick<Parameters<TestingApi['testExtension']>[0], 'cwd' | 'signal' | 'onProgress'>,
	args: Args,
	interact: boolean,
	candidatePath?: string,
	expectedScenarioHash?: string,
) {
	const { cwd, signal } = op
	const paths = [args.previousArtifactPath, args.artifactPath].map((p) => assertInsideWorkspace(p, cwd))
	if (paths[0] === paths[1] || args.previous === args.version)
		throw new UserError('Supply two different builds and versions.')
	const browser = args.store === 'chrome' ? 'chromium' : args.store
	const [, surface, symptom] = args.signalId.split('.')
	let scenarioPath = args.scenarioPath
	if (!scenarioPath) {
		if (!api.generateRegressionTests) throw new UserError('Install @extenshi/cli 0.79.0 or later.')
		if ((surface !== 'popup' && surface !== 'options') || !['blank', 'inactive', 'error'].includes(symptom))
			throw new UserError(
				'Review the source and supply a single test from generate_regression_tests via scenarioPath.',
			)
		const inventory = symptom !== 'blank'
		if (inventory && (!interact || !args.controlLabel || browser === 'firefox'))
			throw new UserError(
				'Control matching needs an approved label, Chromium or Edge, and EXTENSHI_MCP_INTERACT=1.',
			)
		if (browser === 'firefox' && !api.supportsFirefoxRegression)
			throw new UserError('Firefox drafts need @extenshi/cli 0.87.0 or later.')
		const text = inventory
			? `${surface} button ${args.controlLabel} ${symptom === 'inactive' ? 'does nothing' : 'error'}`
			: `${surface} is blank`
		const draft = await api.generateRegressionTests({
			...op,
			artifactPath: paths[1],
			browser,
			complaints: [{ source: 'complaint', text, version: args.version, surface }],
			inventory,
			allowInteractions: false,
			out: `.extenshi/regressions/${randomUUID()}`,
		})
		signal.throwIfAborted()
		const parsed = z.object({ scenarioPath: z.string().optional(), status: z.string() }).parse(draft)
		if (!parsed.scenarioPath)
			return { signalId: args.signalId, status: 'inconclusive', reason: parsed.status }
		await bindRegressionDraft(cwd, draft)
		scenarioPath = parsed.scenarioPath
	}
	const { scenario, original } = await verifyReleaseDraft(cwd, scenarioPath, args, interact)
	if (expectedScenarioHash && original.scenarioHash !== expectedScenarioHash)
		throw new UserError('Scenario changed during the build.')
	const { check } = original
	const runs: Run[] = []
	if (candidatePath) paths.push(assertInsideWorkspace(candidatePath, cwd))
	for (const [i, artifactPath] of paths.entries()) {
		if (i === 2 && comparePair(runs[0], runs[1], args) !== 'regressed') break
		signal.throwIfAborted()
		const out = `.extenshi/test-results/${randomUUID()}`
		const result = await api.testExtension({
			...op,
			mode: 'run',
			browser,
			artifactPath,
			scenarioPath: scenario,
			allowedHosts: [],
			allowInteractions: interact,
			out,
		})
		signal.throwIfAborted()
		if (
			!('scenarios' in result) ||
			result.scenarioFile.sha256 !== original.scenarioHash ||
			result.browser !== browser
		)
			throw new UserError('Scenario or browser changed during comparison.')
		const report = `${out}/report.json`
		const saved = await recordRegressionRun(cwd, scenarioPath, result, report)
		const run = saved?.runs[0]
		if (!run || saved?.scenarioHash !== original.scenarioHash)
			throw new UserError('Could not verify the local report.')
		// Generic history may include a different previous run. Only compare
		// the two observations selected here.
		runs.push({
			...run,
			results: run.results.map((item) => ({
				scenario: item.scenario,
				status: item.status,
				scenarioStatus: item.scenarioStatus,
				step: item.step,
				stepStatus: item.stepStatus,
				...('reason' in item ? { reason: item.reason } : {}),
			})),
		})
		if (!candidatePath)
			await recordBrowserRun(cwd, 'agent', result, {
				artifactPath: i ? args.artifactPath : args.previousArtifactPath,
				scenarioPath,
				reportPath: report,
			}).catch(() => undefined)
	}
	const [before, after] = runs
	return {
		signalId: args.signalId,
		scenarioPath,
		scenarioHash: original.scenarioHash,
		check,
		status:
			!args.scenarioPath && after.sha256 !== original.originalBuild
				? 'inconclusive'
				: comparePair(before, after, args),
		before,
		after,
		...(runs[2] ? { candidate: runs[2] } : {}),
		limits: [
			'Local builds only. The result applies to this check and browser, not every report or the identity of store binaries.',
		],
	}
}
