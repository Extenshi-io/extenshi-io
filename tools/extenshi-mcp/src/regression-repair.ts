import { randomUUID } from 'node:crypto'
import { UserError } from 'fastmcp'
import { z } from 'zod'
import type { Bff } from './bff.js'
import { releaseRegression, reproduceRelease, verifyReleaseDraft } from './release-regression.js'

const commit = z.string().regex(/^[a-f0-9]{40}$/)
export const repairRequest = releaseRegression
	.extend({
		projectId: z.string().uuid().describe('Owner project with a connected writable GitHub repository.'),
		previousCommit: commit.describe('Full SHA of the working ancestor commit.'),
		baseCommit: commit.describe('Full SHA of the failing default branch tip.'),
		previousArtifactPath: z
			.string()
			.min(1)
			.max(1024)
			.describe('Trusted unpacked extension or build source directory at previousCommit.'),
		artifactPath: z
			.string()
			.min(1)
			.max(1024)
			.describe('Trusted unpacked extension or build source directory at baseCommit.'),
		scenarioPath: z
			.string()
			.min(1)
			.max(1024)
			.describe('Unchanged single draft from reproduce_release_regression.'),
		directory: z
			.string()
			.max(180)
			.regex(/^([\w-][\w.-]*(\/[\w-][\w.-]*)*)?$/)
			.default('')
			.describe('Extension folder in both commits, empty for repository root.'),
		build: z
			.object({
				output: z
					.enum(['dist', 'build'])
					.describe('Untracked output directory containing the built extension.'),
				versionFile: z
					.enum(['manifest.json', 'public/manifest.json', 'src/manifest.json', 'package.json'])
					.describe('Tracked JSON file with the same version as the output manifest.'),
			})
			.strict()
			.optional()
			.describe(
				'Only on explicit request. Run npm run build for the two trusted source roots in EXTENSHI_TRUSTED_REPAIR_SOURCES and a temporary edited copy. Requires CLI 0.90+, edits or patches under src/ and installed dependencies.',
			),
		restorePath: z
			.string()
			.max(180)
			.optional()
			.describe('Restore a whole runtime file. Omit when using edits or patches.'),
		patches: z
			.array(
				z
					.object({
						path: z
							.string()
							.min(1)
							.max(180)
							.describe('Runtime file relative to the project. Build mode requires src/.'),
						find: z
							.string()
							.max(4096)
							.describe('Unique exact current text. Empty only to create a missing file.'),
						replace: z
							.string()
							.max(4096)
							.describe('Reviewed replacement code, or empty to delete the match. Do not include secrets.'),
					})
					.strict(),
			)
			.min(1)
			.max(20)
			.optional()
			.describe(
				'Up to 20 changes across five files. Sends replacement text (16 KiB total) after verification. Requires explicit owner permission and EXTENSHI_MCP_REPAIR_PATCHES=1.',
			),
		edits: z
			.array(
				z
					.object({
						path: z
							.string()
							.min(1)
							.max(180)
							.describe(
								'Runtime HTML, CSS, JS or MJS relative to the extension folder. With build, edit src/ only, also TS, JSX, TSX or Vue.',
							),
						find: z
							.string()
							.min(1)
							.max(4096)
							.describe('Unique exact text in the current file. Include context if needed.'),
						replace: z
							.string()
							.max(4096)
							.describe('Exact fragment from the same file in the working version, or empty to delete.'),
					})
					.strict(),
			)
			.min(1)
			.max(20)
			.optional()
			.describe(
				'Up to 20 non-overlapping edits across up to five files. All offsets are resolved against the unmodified release.',
			),
		days: z.number().int().min(1).max(30).default(7).describe('Comparison window from monitor_release.'),
	})
	.strict()

export async function proposeRepair(
	api: Parameters<typeof reproduceRelease>[0],
	op: Parameters<typeof reproduceRelease>[1],
	args: z.infer<typeof repairRequest>,
	interact: boolean,
	bff: Pick<Bff, 'proposeRegressionFix'>,
) {
	const {
		projectId,
		previousCommit,
		baseCommit,
		directory,
		restorePath,
		edits,
		patches,
		signalId,
		store,
		previous,
		version,
		days,
	} = args
	if ([edits, patches, restorePath].filter((v) => v !== undefined).length !== 1 || restorePath === '')
		throw new UserError('Choose just one of edits, patches or restorePath.')
	if (patches && process.env.EXTENSHI_MCP_REPAIR_PATCHES !== '1')
		throw new UserError(
			'New code runs locally and replacement text goes to Dojo. The owner must enable EXTENSHI_MCP_REPAIR_PATCHES=1 when starting MCP.',
		)
	const changes = patches ?? edits
	if (args.build && !changes) throw new UserError('Build mode requires targeted source edits or patches.')
	const paths = changes?.map((e) => e.path) ?? [restorePath ?? '']
	if (
		previousCommit === baseCommit ||
		previous === version ||
		paths.some((file) => {
			const path = directory ? `${directory}/${file}` : file
			return (
				!(args.build
					? /^src\/([\w-][\w.-]*\/)*[\w-][\w.-]*\.(html|css|m?js|[jt]sx|ts|vue)$/.test(file)
					: /^[\w-][\w.-]*(\/[\w-][\w.-]*)*\.(html|css|m?js)$/.test(path)) ||
				/(^|[./_-])(tests?|spec|fixtures?|node_modules|scripts|ci|__tests__)([./_-]|$)/i.test(path)
			)
		})
	)
		throw new UserError(
			'Choose different commits and runtime files. Test and infrastructure changes are excluded.',
		)
	const inputs = {
		...op,
		previousArtifactPath: args.previousArtifactPath,
		artifactPath: args.artifactPath,
		out: `.extenshi/repairs/${randomUUID()}`,
	}
	// Do not start host scripts for a missing or mismatched draft. Pin the
	// same scenario across the build, including any changes made by scripts.
	let expectedScenarioHash: string | undefined
	const prepare = async () => {
		if (patches && !api.preparePatchRepair)
			throw new UserError('Install @extenshi/cli 0.91.0 or later for new code patches.')
		if (args.build && !patches && !api.prepareBundledRepair)
			throw new UserError('Install @extenshi/cli 0.90.0 or later for project builds.')
		if (args.build || patches) {
			const draft = await verifyReleaseDraft(op.cwd, args.scenarioPath, args, interact)
			expectedScenarioHash = draft.original.scenarioHash
		}
		if (patches && api.preparePatchRepair)
			return api.preparePatchRepair({ ...inputs, build: args.build, patches })
		if (args.build && edits && api.prepareBundledRepair)
			return api.prepareBundledRepair({ ...inputs, build: args.build, edits })
		const run = edits ? api.prepareTargetedRepair : api.prepareRegressionRepair
		if (!run)
			throw new UserError(
				edits
					? 'Install @extenshi/cli 0.89.0 or later for targeted edits.'
					: 'Install @extenshi/cli 0.88.0 or later.',
			)
		return run({ ...inputs, restorePath, edits })
	}
	const builds = await prepare()
	try {
		if (patches && !builds.patches?.length) throw new UserError('The CLI did not return a verified patch.')
		const result = await reproduceRelease(
			api,
			op,
			{ ...args, previousArtifactPath: builds.before.artifactPath, artifactPath: builds.after.artifactPath },
			interact,
			builds.fixed.artifactPath,
			expectedScenarioHash,
		)
		if (result.status !== 'regressed' || !('before' in result))
			return { status: 'not_proposed', reason: result.status }
		const { before, after, candidate, scenarioHash, check } = result
		if (
			!candidate ||
			!scenarioHash ||
			!before.environment ||
			!before.browserVersion ||
			candidate.environment !== before.environment ||
			candidate.browser !== before.browser ||
			candidate.extensionVersion !== version ||
			candidate.results[0]?.status !== 'not-reproduced' ||
			candidate.results[0].scenario !== after.results[0].scenario ||
			before.sha256 !== builds.before.sha256 ||
			after.sha256 !== builds.after.sha256 ||
			candidate.sha256 !== builds.fixed.sha256
		)
			return { status: 'not_proposed', reason: 'candidate_not_verified' }
		op.signal.throwIfAborted()
		const evidence = (run: typeof before, tree: string) => ({
			tree,
			artifact: run.sha256,
			report: run.reportHash,
			status: run.results[0].status,
		})
		// Only explicit patches transmit replacement text. Never send find strings or raw reports.
		return await bff
			.proposeRegressionFix({
				projectId,
				previousCommit,
				baseCommit,
				directory,
				...(args.build ? { build: args.build } : {}),
				...(patches ? { patches: builds.patches } : edits ? { ranges: builds.ranges } : { restorePath }),
				signalId,
				store,
				previous,
				version,
				days,
				scenarioHash,
				check,
				environment: before.environment,
				browserVersion: before.browserVersion,
				before: evidence(before, builds.before.tree),
				after: evidence(after, builds.after.tree),
				candidate: evidence(candidate, builds.fixed.tree),
			})
			.catch(() => {
				throw new UserError(
					'Could not confirm the complaint, repository permissions or matching builds. Check the report and both commits. Check Dojo for an existing request before retrying.',
				)
			})
	} finally {
		builds.dispose()
	}
}
