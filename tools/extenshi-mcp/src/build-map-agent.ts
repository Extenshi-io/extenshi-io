/**
 * What an agent does on the build map (plan 2026-11-03-extension-build-map
 * §6.3–6.4, phase 2): report a step, offer the author variants to choose from,
 * record the author's answer from the chat, and wait for the author's answer.
 *
 * The CLI (`extenshi map step|review|choose|wait`) and the stdio MCP server
 * (`report_build_step`, `request_build_review`, `get_build_map`) both call
 * these. Every write goes through updateMapState, so it lands in the one map of
 * the project from whichever worktree the agent works in, and an open page shows
 * it within a second. The MCP server ships a byte-identical copy of this file
 * next to its copy of build-map-store.ts; build-map-store-sync.test.ts there
 * fails on any drift. Edit this file, then copy it over.
 *
 * Files an agent names are resolved here. Evidence files are hashed, so the
 * journal entry is `checked`. A variant's preview and image must be files of
 * the project, in the main checkout or any of its worktrees, or https
 * addresses. The map server serves those files only for a variant that names
 * them (reviewFileOnDisk), so naming a file elsewhere is refused up front.
 *
 * What the author looks at before a task of their own (phase 2h): `leaveMaterial`
 * writes an agent's note and files onto a step; `mapLooks` is what the map then
 * shows there, each file found in whichever checkout has it, compared with the
 * hash it had when the agent named it, and a declarations file read as a table.
 */

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, readdir, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import {
	answerBuildReview,
	BUILD_INPUT_WORDS,
	BUILD_MAP_SKILL,
	type BuildAsk,
	type BuildAuthorAnswer,
	type BuildConsent,
	type BuildCredits,
	type BuildDeclarationRow,
	type BuildEvidenceWhere,
	type BuildFacts,
	type BuildLook,
	type BuildLookItem,
	type BuildMapState,
	type BuildMapView,
	type BuildModulesSummary,
	type BuildModuleView,
	type BuildNodeRecord,
	type BuildNodeView,
	type BuildReview,
	type BuildStepReport,
	buildAsks,
	buildAuthorAnswers,
	buildLooks,
	buildMaterialHow,
	buildModulesSummary,
	buildNodeById,
	buildOfferHow,
	buildReviewLocationValid,
	buildReviewOnMap,
	buildReviewTask,
	buildSkillRef,
	buildStepConsent,
	buildStepSkills,
	confirmBuildTask,
	deriveBuildMap,
	keepBuildStep,
	openBuildReview,
	parseBuildDeclarations,
	proposeBuildAnswer,
	reportBuildStep,
	setBuildMaterial,
	setBuildSetting,
} from '@extenshi/contracts'
import { readFileFacts } from './build-map-files.js'
import { browserChecks } from './build-map-runs.js'
import {
	type MapClient,
	mapSkew,
	probeServer,
	projectCheckouts,
	type RunningServer,
	readMapState,
	updateMapState,
} from './build-map-store.js'

/** The file types a variant's preview or image may be, with the type the map server answers with. */
export const REVIEW_FILE_TYPES: Readonly<Record<string, string>> = {
	'.html': 'text/html; charset=utf-8',
	'.htm': 'text/html; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.webp': 'image/webp',
	'.gif': 'image/gif',
}
export const REVIEW_FILE_MAX_BYTES = 20 * 1024 * 1024
/**
 * What the map opens for the author out of a step's materials: the review
 * types, and text as plain text (never as a page: a note or a JSON file runs nothing).
 */
export const LOOK_FILE_TYPES: Readonly<Record<string, string>> = {
	...REVIEW_FILE_TYPES,
	'.md': 'text/plain; charset=utf-8',
	'.txt': 'text/plain; charset=utf-8',
	'.json': 'text/plain; charset=utf-8',
	'.csv': 'text/plain; charset=utf-8',
}
/** A declarations file bigger than this is shown as a file, not read as a table. */
const DECLARATIONS_FILE_MAX_BYTES = 512 * 1024
/** Evidence files bigger than this are refused rather than hashed for minutes. */
const EVIDENCE_FILE_MAX_BYTES = 64 * 1024 * 1024

const isHttps = (value: string) => /^https:\/\//i.test(value)
const hasScheme = (value: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(value)

function inside(root: string, file: string): boolean {
	const relative = path.relative(root, file)
	return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/** The project directory in every checkout of the repository, resolved: the map home first. */
async function checkoutRoots(home: string): Promise<string[]> {
	const roots: string[] = []
	for (const dir of await projectCheckouts(home)) {
		try {
			const real = await realpath(dir)
			if (!roots.includes(real)) roots.push(real)
		} catch {
			// A worktree removed since git listed it.
		}
	}
	return roots.length ? roots : [home]
}

async function sha256Of(file: string): Promise<string> {
	const hash = createHash('sha256')
	for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
	return hash.digest('hex')
}

/**
 * The file an agent named, as an absolute path: against `from` (the directory
 * the command ran in, or the MCP call's projectDir) first. A relative path that
 * is not there is looked for in every checkout of the project, so an agent
 * whose tool runs in the main checkout can name a file of its worktree the way
 * the worktree has it. Found in several checkouts, it is ambiguous and refused
 * with what to pass instead.
 */
export async function locateFile(home: string, from: string, given: string): Promise<string> {
	const direct = path.resolve(from, given)
	try {
		await access(direct)
		return direct
	} catch {
		// Not where the caller is.
	}
	if (path.isAbsolute(given)) return direct
	const found: string[] = []
	for (const root of await checkoutRoots(home)) {
		const candidate = path.join(root, given)
		try {
			await access(candidate)
			if (!found.includes(candidate)) found.push(candidate)
		} catch {
			// Not in this checkout.
		}
	}
	if (found.length > 1)
		throw new Error(
			`${given}: not in ${from}, and ${found.length} checkouts of the project have it (${found.join(', ')}). Run the command in the checkout you mean (MCP: set projectDir to it), or give the full path.`,
		)
	return found[0] ?? direct
}

/**
 * Where a variant's preview or image is, as the state file keeps it: an https
 * address as given; a file relative to `home` when it is in the main checkout,
 * absolute when it is in another checkout of the project. Throws for anything
 * else, with what to do instead.
 */
export async function resolveReviewFile(
	home: string,
	from: string,
	value: string,
	options: { set?: boolean } = {},
): Promise<string> {
	const given = value.trim()
	if (hasScheme(given)) {
		if (isHttps(given) && buildReviewLocationValid(given)) return given
		throw new Error(`${given}: a preview is a file of the project or an https address.`)
	}
	let real: string
	try {
		real = await realpath(await locateFile(home, from, given))
	} catch (error) {
		if (error instanceof Error && error.message.startsWith(`${given}: not in `)) throw error
		throw new Error(`${given}: no such file.`)
	}
	const info = await stat(real)
	// A set of images: a folder, or the index `extenshi screenshots` writes. The map draws the gallery itself.
	if (options.set && (info.isDirectory() || path.basename(real).toLowerCase() === REVIEW_SET_INDEX)) {
		const stored = inside(home, real) ? path.relative(home, real) : real
		if (!inside(home, real) && !(await checkoutRoots(home)).some((root) => inside(root, real)))
			throw new Error(
				`${given}: outside the project, so the map will not serve it. Keep the images inside the project (any of its git worktrees works).`,
			)
		const set = await reviewSetOnDisk(home, stored)
		if (!set?.frames.length)
			throw new Error(
				`${given}: no images to show. A set is a folder with images (${REVIEW_SET_IMAGE_TYPES.join(', ')}) or the screenshots.json that \`extenshi screenshots\` writes.`,
			)
		return stored
	}
	const type = REVIEW_FILE_TYPES[path.extname(real).toLowerCase()]
	if (!type)
		throw new Error(
			`${given}: a preview is an HTML page or an image (${Object.keys(REVIEW_FILE_TYPES).join(', ')})${options.set ? ', a folder of images, or a screenshots.json' : ''}.`,
		)
	if (!info.isFile()) throw new Error(`${given}: not a file.`)
	if (info.size > REVIEW_FILE_MAX_BYTES)
		throw new Error(`${given}: larger than ${REVIEW_FILE_MAX_BYTES / 1024 / 1024} MB.`)
	if (inside(home, real)) return path.relative(home, real)
	// Asking git for the other checkouts costs a process or two: only for a file outside the main one.
	if ((await checkoutRoots(home)).some((root) => inside(root, real))) return real
	throw new Error(
		`${given}: outside the project, so the map will not serve it. Write the preview inside the project (any of its git worktrees works).`,
	)
}

/**
 * The file behind a variant's preview or image, if the map may serve it: it
 * is a file of a checkout of the project, of a type in REVIEW_FILE_TYPES, and
 * not too big. Checked again at every request, since files change.
 */
export async function reviewFileOnDisk(
	home: string,
	stored: string,
): Promise<{ file: string; type: string; bytes: number } | undefined> {
	if (!buildReviewLocationValid(stored) || hasScheme(stored)) return undefined
	try {
		const real = await realpath(path.isAbsolute(stored) ? stored : path.join(home, stored))
		const type = REVIEW_FILE_TYPES[path.extname(real).toLowerCase()]
		if (!type) return undefined
		const info = await stat(real)
		if (!info.isFile() || info.size > REVIEW_FILE_MAX_BYTES) return undefined
		if (!inside(home, real) && !(await checkoutRoots(home)).some((root) => inside(root, real)))
			return undefined
		return { file: real, type, bytes: info.size }
	} catch {
		return undefined
	}
}

/** The index `extenshi screenshots` writes next to the frames. */
export const REVIEW_SET_INDEX = 'screenshots.json'
/** Images a set may hold. */
export const REVIEW_SET_IMAGE_TYPES: readonly string[] = ['.png', '.jpg', '.jpeg', '.webp', '.gif']
/** Frames of one set the map draws; the rest are counted, not shown. */
export const REVIEW_SET_FRAMES_MAX = 240

/** One image of a set: where it is, the group it is drawn under (a locale, a folder) and its caption. */
export type ReviewSetFrame = {
	file: string
	type: string
	bytes: number
	group: string
	caption: string
	width?: number
	height?: number
}
export type ReviewSet = { frames: ReviewSetFrame[]; more: number }

/** Whether a variant's stored preview is a set (a folder or a screenshots.json), by its name alone: what the page can tell. */
export function reviewSetPath(stored: string): boolean {
	if (hasScheme(stored)) return false
	return (
		path.basename(stored).toLowerCase() === REVIEW_SET_INDEX ||
		REVIEW_FILE_TYPES[path.extname(stored).toLowerCase()] === undefined
	)
}

/**
 * The images of a set variant, if the map may serve them: a folder of the
 * project (images under it, up to three folders deep, grouped by folder), or a
 * `screenshots.json` (its `files`, grouped by locale, one frame per distinct
 * image, captioned with the scene, the size and the stores it is for). Every
 * frame is checked like a single preview file: inside a checkout of the
 * project, an image, not too big. Read again at every request.
 */
export async function reviewSetOnDisk(home: string, stored: string): Promise<ReviewSet | undefined> {
	if (!buildReviewLocationValid(stored) || hasScheme(stored)) return undefined
	let real: string
	let info: Awaited<ReturnType<typeof stat>>
	try {
		real = await realpath(path.isAbsolute(stored) ? stored : path.join(home, stored))
		info = await stat(real)
	} catch {
		return undefined
	}
	const roots = await checkoutRoots(home)
	const allowed = (file: string) => inside(home, file) || roots.some((root) => inside(root, file))
	if (!allowed(real)) return undefined
	type Wanted = { file: string; group: string; caption: string; width?: number; height?: number }
	const wanted: Wanted[] = []
	if (info.isDirectory()) {
		const walk = async (dir: string, depth: number) => {
			const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
			entries.sort((a, b) => a.name.localeCompare(b.name))
			for (const entry of entries) {
				if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
				const file = path.join(dir, entry.name)
				if (entry.isDirectory() && depth < 3) await walk(file, depth + 1)
				else if (entry.isFile() && REVIEW_SET_IMAGE_TYPES.includes(path.extname(entry.name).toLowerCase()))
					wanted.push({
						file,
						group: path.relative(real, dir).split(path.sep).join(' / '),
						caption: entry.name,
					})
			}
		}
		await walk(real, 0)
	} else if (info.isFile() && path.basename(real).toLowerCase() === REVIEW_SET_INDEX) {
		let index: unknown
		try {
			index = JSON.parse(await readFile(real, 'utf8'))
		} catch {
			return undefined
		}
		const files = (index as { files?: unknown } | null)?.files
		if (!Array.isArray(files)) return undefined
		// The same frame is written once per store: show it once, and say which stores it is for.
		const seen = new Map<string, Wanted & { stores: string[]; scene: string }>()
		const text = (value: unknown) => (typeof value === 'string' ? value : '')
		for (const raw of files) {
			if (typeof raw !== 'object' || raw === null) continue
			const entry = raw as Record<string, unknown>
			const rel = text(entry.path)
			if (!rel || path.isAbsolute(rel)) continue
			const locale = text(entry.locale)
			const key = `${locale}|${text(entry.sha256) || rel}`
			const store = text(entry.store)
			const known = seen.get(key)
			if (known) {
				if (store && !known.stores.includes(store)) known.stores.push(store)
				continue
			}
			const frame = {
				file: path.join(path.dirname(real), rel),
				group: locale,
				caption: '',
				scene: text(entry.scene) || path.basename(rel),
				...(typeof entry.width === 'number' && typeof entry.height === 'number'
					? { width: entry.width, height: entry.height }
					: {}),
				stores: store ? [store] : [],
			}
			seen.set(key, frame)
			wanted.push(frame)
		}
		for (const frame of seen.values())
			frame.caption = [
				frame.scene,
				frame.width && frame.height ? `${frame.width}×${frame.height}` : '',
				frame.stores.join(', '),
			]
				.filter(Boolean)
				.join(' · ')
	} else return undefined
	const frames: ReviewSetFrame[] = []
	let more = 0
	for (const want of wanted) {
		if (frames.length >= REVIEW_SET_FRAMES_MAX) {
			more += 1
			continue
		}
		try {
			const file = await realpath(want.file)
			const ext = path.extname(file).toLowerCase()
			const type = REVIEW_SET_IMAGE_TYPES.includes(ext) ? REVIEW_FILE_TYPES[ext] : undefined
			const size = await stat(file)
			if (!type || !size.isFile() || size.size > REVIEW_FILE_MAX_BYTES || !allowed(file)) continue
			frames.push({
				file,
				type,
				bytes: size.size,
				group: want.group,
				caption: want.caption,
				...(want.width && want.height ? { width: want.width, height: want.height } : {}),
			})
		} catch {
			// Named in the index and gone from the disk.
		}
	}
	return { frames, more }
}

/**
 * The file behind a material or a report (journalPath: relative to the checkout
 * that holds it), if the map may open it: found in the main checkout or, while
 * the agent's work is not merged yet, in another checkout of the project;
 * preferring the copy that still has the hash the agent named. `changed`: no
 * copy has that hash any more. Checked again at every request.
 */
export async function lookFileOnDisk(
	home: string,
	item: { file: string; sha256?: string },
): Promise<{ file: string; type: string; bytes: number; changed?: true } | undefined> {
	if (!buildReviewLocationValid(item.file) || hasScheme(item.file)) return undefined
	const type = LOOK_FILE_TYPES[path.extname(item.file).toLowerCase()]
	if (!type) return undefined
	const roots = await checkoutRoots(home)
	const places = path.isAbsolute(item.file)
		? [item.file]
		: [...new Set([home, ...roots])].map((root) => path.join(root, item.file))
	let first: { file: string; type: string; bytes: number } | undefined
	for (const place of places) {
		try {
			const real = await realpath(place)
			if (LOOK_FILE_TYPES[path.extname(real).toLowerCase()] !== type) continue
			const info = await stat(real)
			if (!info.isFile() || info.size > REVIEW_FILE_MAX_BYTES) continue
			if (!inside(home, real) && !roots.some((root) => inside(root, real))) continue
			const found = { file: real, type, bytes: info.size }
			if (!item.sha256 || (await sha256Cached(real, info.mtimeMs, info.size)) === item.sha256) return found
			first ??= found
		} catch {
			// Not in this checkout.
		}
	}
	return first ? { ...first, changed: true } : undefined
}

const hashCache = new Map<string, { key: string; sha256: string }>()

/** A file's hash, hashed again only when its size or modification time changed: the map asks about once a second. */
async function sha256Cached(file: string, mtimeMs: number, size: number): Promise<string> {
	const key = `${mtimeMs}:${size}`
	const cached = hashCache.get(file)
	if (cached?.key === key) return cached.sha256
	const sha256 = await sha256Of(file)
	if (hashCache.size > 500) hashCache.clear()
	hashCache.set(file, { key, sha256 })
	return sha256
}

/**
 * One thing the author looks at, as the map shows it: `open` when the map
 * serves the file; `changed` when the file is not what the agent named any
 * more; `missing` when no checkout has it; `rows` when it is a declarations
 * file, drawn as a table.
 */
export type MapLookItem = BuildLookItem & {
	open?: true
	changed?: true
	missing?: true
	rows?: BuildDeclarationRow[]
}
export type MapLook = Omit<BuildLook, 'items'> & { items: MapLookItem[] }

/** What every step waiting on the author shows them (buildLooks), with each file looked up on disk. */
export async function mapLooks(
	home: string,
	state: Pick<BuildMapState, 'materials' | 'evidence'>,
	view: BuildMapView,
): Promise<Record<string, MapLook>> {
	const looks: Record<string, MapLook> = {}
	for (const [id, look] of Object.entries(buildLooks(state, view))) {
		const items: MapLookItem[] = []
		for (const item of look.items) {
			if (!('file' in item)) {
				items.push(item)
				continue
			}
			const found = await lookFileOnDisk(home, item).catch(() => undefined)
			if (!found) {
				// A file of a type the map does not open is still named; one that is gone says so.
				const known = LOOK_FILE_TYPES[path.extname(item.file).toLowerCase()] !== undefined
				items.push({ ...item, ...(known ? { missing: true as const } : {}) })
				continue
			}
			let rows: BuildDeclarationRow[] | undefined
			if (path.extname(found.file).toLowerCase() === '.json' && found.bytes <= DECLARATIONS_FILE_MAX_BYTES)
				try {
					rows = parseBuildDeclarations(JSON.parse(await readFile(found.file, 'utf8')))
				} catch {
					// Not JSON after all: shown as a file.
				}
			items.push({
				...item,
				open: true,
				...(found.changed ? { changed: true as const } : {}),
				...(rows ? { rows } : {}),
			})
		}
		looks[id] = { ...look, items }
	}
	return looks
}

/** The note an agent left for the author on a step, whatever the step's status: the top of its panel. */
export type MapNote = { note: string; by: string; at: string }

/** Every step's note to the author (the `note` of its materials), for the map to show first on the step. */
export function mapNotes(state: Pick<BuildMapState, 'materials'>): Record<string, MapNote> {
	const notes: Record<string, MapNote> = {}
	for (const [id, material] of Object.entries(state.materials ?? {}))
		if (material.note) notes[id] = { note: material.note, by: material.agent, at: material.at }
	return notes
}

export type MaterialInput = {
	node: string
	agent: string
	note?: string
	/** Project files for the author to open; hashed, so the map can say when one changed since. */
	files?: readonly string[]
	urls?: readonly string[]
}

/**
 * Leave on a step what the author looks at before they decide: a note and
 * files (resolved against `from`, the directory the agent works in) or https
 * pages. Replaces what was left before; nothing at all takes it off.
 */
export async function leaveMaterial(
	home: string,
	from: string,
	input: MaterialInput,
): Promise<BuildMapState> {
	for (const file of input.files ?? [])
		if (!LOOK_FILE_TYPES[path.extname(file).toLowerCase()])
			throw new Error(
				`${file}: the map opens ${Object.keys(LOOK_FILE_TYPES).join(', ')} for the author. Write what they need to see in one of those.`,
			)
	const hashed = await evidenceFiles(home, from, input.files ?? [])
	const items = [
		...hashed.flatMap((where) => ('file' in where ? [{ file: where.file, sha256: where.sha256 }] : [])),
		...(input.urls ?? []).map((url) => ({ url })),
	]
	return updateMapState(home, (current) =>
		setBuildMaterial(current, {
			node: input.node,
			agent: input.agent,
			...(input.note ? { note: input.note } : {}),
			items,
			at: new Date().toISOString(),
		}),
	)
}

/** Whether a directory between `home` and `file` has a `.git` of its own: a checkout nested in the main one. */
async function nestedCheckout(home: string, file: string): Promise<boolean> {
	for (let dir = path.dirname(file); inside(home, dir); dir = path.dirname(dir)) {
		try {
			await access(path.join(dir, '.git'))
			return true
		} catch {
			// not this one
		}
	}
	return false
}

/**
 * Where an evidence file is, as the journal keeps it: relative to the project
 * directory of the checkout that holds it. A file an agent wrote in a worktree
 * gets the path it has in the main checkout once the work is merged
 * (`src/manifest.json`, not `.claude/worktrees/<name>/src/manifest.json` or an
 * absolute path that is gone with the worktree). Only a file outside every
 * checkout of the project stays absolute.
 */
async function journalPath(home: string, real: string, roots: () => Promise<string[]>): Promise<string> {
	// Asking git for the checkouts costs a process or two: only for a file outside the
	// main checkout, or under a directory with a .git of its own (a worktree nested in it).
	if (inside(home, real) && !(await nestedCheckout(home, real))) return path.relative(home, real)
	const holder = (await roots()).filter((root) => inside(root, real)).sort((a, b) => b.length - a.length)[0]
	return holder ? path.relative(holder, real) : real
}

/**
 * Evidence files hashed, each where the journal keeps it (journalPath). Throws
 * for a file that is not there.
 */
export async function evidenceFiles(
	home: string,
	from: string,
	files: readonly string[],
): Promise<BuildEvidenceWhere[]> {
	const where: BuildEvidenceWhere[] = []
	let roots: Promise<string[]> | undefined
	const checkouts = () => {
		roots ??= checkoutRoots(home)
		return roots
	}
	for (const given of files) {
		const absolute = await locateFile(home, from, given)
		let info: Awaited<ReturnType<typeof stat>>
		try {
			info = await stat(absolute)
		} catch {
			throw new Error(`${given}: no such file.`)
		}
		if (!info.isFile()) throw new Error(`${given}: not a file.`)
		if (info.size > EVIDENCE_FILE_MAX_BYTES)
			throw new Error(
				`${given}: larger than ${EVIDENCE_FILE_MAX_BYTES / 1024 / 1024} MB; name a smaller file as proof.`,
			)
		const real = await realpath(absolute)
		where.push({ file: await journalPath(home, real, checkouts), sha256: await sha256Of(real) })
	}
	return where
}

/**
 * The map as the running map server derives it: with the project facts and
 * the bound Dojo project. Undefined when no server runs or it does not answer.
 * `client` tells the server which program asks (probeServer); `server` says
 * which release and graph revision the map runs.
 */
export async function serverSnapshot(
	home: string,
	client?: MapClient,
): Promise<
	| { url: string; server: RunningServer; snapshot: { view: BuildMapView } & Record<string, unknown> }
	| undefined
> {
	const server = await probeServer(home, client)
	if (!server) return undefined
	try {
		const response = await fetch(`http://127.0.0.1:${server.port}/api/map`, {
			signal: AbortSignal.timeout(3_000),
		})
		if (!response.ok) return undefined
		const snapshot = (await response.json()) as { view?: BuildMapView } & Record<string, unknown>
		return snapshot.view
			? { url: server.url, server, snapshot: snapshot as { view: BuildMapView } }
			: undefined
	} catch {
		return undefined
	}
}

/**
 * What an agent should know about the release the author's map runs, in one
 * sentence: the map draws older steps than the agent knows (switch it), newer
 * ones (update the agent's own tool), or a newer release is out. Undefined
 * when the two agree and nothing newer is known.
 */
export function mapUpdateNote(
	server: Pick<RunningServer, 'version' | 'graph' | 'available' | 'updating'>,
	client: MapClient,
): string | undefined {
	const tool = client.kind === 'cli' ? 'this CLI' : 'this MCP server'
	const switchIt =
		client.kind === 'cli' ? '`extenshi map update`' : '`npx @extenshi/cli@latest map update` in the project'
	if (server.updating)
		return `The map is restarting on @extenshi/cli ${server.updating}; the author's page reloads by itself.`
	const skew = mapSkew(server, client)
	if (skew === 'map_older' && client.graph > server.graph)
		return `The author's map draws an older set of steps (revision ${server.graph}) than ${tool} knows (revision ${client.graph}). Run ${switchIt} to restart it on the newer steps. Nothing on the map is lost: open review rounds, picks, proposed answers, module switches and materials stay; only text the author is typing on the page and has not saved goes with the reload.`
	if (skew === 'map_older')
		return `The author's map runs @extenshi/cli ${server.version}, older than this CLI (${client.version}). Run ${switchIt} to restart it on this release; everything on the map stays (review rounds, picks, proposals, module switches, materials).`
	if (skew === 'client_older')
		return client.kind === 'cli'
			? `The author's map draws newer steps (revision ${server.graph}) than this CLI (revision ${client.graph}). Run the latest CLI: npx @extenshi/cli@latest map …`
			: `The author's map draws newer steps (revision ${server.graph}) than this MCP server (revision ${client.graph}). Restart the MCP server on the latest @extenshi/mcp so its checks match the map.`
	if (server.available)
		return `@extenshi/cli ${server.available} is out; the author's map runs ${server.version}. The author can press Update on the map, or run \`npx @extenshi/cli@latest map update\` in the project.`
	return undefined
}

/** The address that opens one step on the map. */
export const stepUrl = (url: string, node: string) => `${url.replace(/#.*$/, '')}#node=${node}`

/** A question waiting on the author, with the link that opens its step on the running map. */
export type MapAsk = BuildAsk & { link?: string }

/** What an agent does with `needsYou`; said wherever the list is given. */
export const NEEDS_YOU_HOW =
	'Each entry is a question for the author. Put every one to them in this same reply, one at a time: what it decides, the options with the current values, your recommendation, and the link. Never list step ids alone, and never answer for the author.'

/**
 * The steps waiting on the author as questions (`needsYou` of `map status
 * --json` and get_build_map): what each decides, the options and their current
 * values, where the author answers, and the steps it holds up. `url`: the
 * running map, for a link to each step. `looks`: what each step shows the
 * author before they decide (the snapshot's `look`, or buildLooks).
 */
export function needsYouOf(
	view: BuildMapView,
	reviews: Record<string, BuildReview> = {},
	url?: string,
	looks?: Record<string, BuildLook>,
): MapAsk[] {
	return buildAsks(view, reviews, looks).map((ask) => ({
		...ask,
		...(url ? { link: stepUrl(url, ask.id) } : {}),
	}))
}

/**
 * The optional modules for `map status --json` and get_build_map: each with
 * its switch, where the value comes from and what it adds, and the set in
 * numbers. Undefined for a map that runs a release without them.
 */
export function modulesOf(
	view: BuildMapView,
): { summary: BuildModulesSummary; list: BuildModuleView[] } | undefined {
	const summary = buildModulesSummary(view)
	return summary && view.modules ? { summary, list: view.modules } : undefined
}

/**
 * Record the author's answer about a module from the chat: on, off, or back to
 * what the project suggests (`on: null`). The author confirms the set on the map.
 */
export async function setModule(
	home: string,
	input: { setting: string; on: boolean | null; agent: string; note?: string },
): Promise<string | undefined> {
	const at = new Date().toISOString()
	let before: BuildMapState | undefined
	const after = await updateMapState(home, (current) => {
		before = current
		return setBuildSetting(current, { ...input, via: 'chat', at })
	})
	return after === before ? undefined : at
}

/** A published skill as an agent is told about it: what it teaches and the file to download. */
export type StepSkill = { name: string; teaches: string; url: string }

/** How an agent uses the skills a step names; said wherever skills are listed. */
export const SKILLS_HOW =
	'Load the skills of a step before you work on it. Use the copy your client has installed when there is one (the Extenshi plugin ships them all); otherwise download the SKILL.md at `url` and follow it.'

/** The skills with the instructions for a step's work (the graph's `skills`), in the step's order. */
export function skillsOfStep(node: string): StepSkill[] {
	return buildStepSkills(node).map(({ name, teaches, url }) => ({ name, teaches, url }))
}

export type MapSkills = {
	how: string
	/** The skill for working on the map itself, whatever the step. */
	map?: StepSkill
	/** Step id → skill names, for every step this extension needs that is not done yet. */
	steps: Record<string, string[]>
	/** Skill name → what it teaches and the file to download, for the names in `steps`. */
	index: Record<string, { teaches: string; url: string }>
}

/**
 * The skills of the steps still ahead, for `map status --json` and
 * get_build_map: an agent choosing a step from `next` sees which instructions
 * to load first. Done and switched-off steps are left out.
 */
export function mapSkills(view: BuildMapView): MapSkills {
	const steps: MapSkills['steps'] = {}
	const index: MapSkills['index'] = {}
	for (const node of Object.values(view.nodes)) {
		if (node.status === 'inactive' || node.status === 'done') continue
		const skills = skillsOfStep(node.id)
		if (!skills.length) continue
		steps[node.id] = skills.map((skill) => skill.name)
		for (const { name, teaches, url } of skills) index[name] = { teaches, url }
	}
	const map = buildSkillRef(BUILD_MAP_SKILL)
	return {
		how: SKILLS_HOW,
		...(map ? { map: { name: map.name, teaches: map.teaches, url: map.url } } : {}),
		steps,
		index,
	}
}

/** One task of a step's checklist, as an agent reads it. */
export type StepTask = { task: number; t: string; by: 'author' | 'agent'; done: boolean }

/** The task a step is on, by its number and text; `byAuthor` when only the author does it. */
export type StepCurrent = {
	task: number
	t: string
	byAuthor?: true
	/** The author's task is next and the step says what they need to see: what to leave for them, and how. */
	prepare?: string
	/** The author's choice between variants is next, and offering them is still the agent's move: how. */
	agentOwes?: string
}

/** A step whose next move is the agent's although the task is the author's: variants to offer. */
export type AgentOwes = { id: string; label: string; owes: 'offer'; do: string }

/** What `agentOwes` is; said wherever the list is given. */
export const AGENT_OWES_HOW =
	'These steps are on a task of the author, but the next move is yours: the author has nothing to choose from yet. Do not list them as waiting on the author.'

/**
 * The steps that owe the author variants (`owes: 'offer'` in the view), for
 * `map status --json` and get_build_map: each with the command that offers them.
 */
export function agentOwesOf(view: BuildMapView): AgentOwes[] {
	return Object.values(view.nodes).flatMap((step): AgentOwes[] => {
		const node = step.owes === 'offer' ? buildNodeById(step.id) : undefined
		return node ? [{ id: node.id, label: node.label, owes: 'offer', do: buildOfferHow(node) }] : []
	})
}

/** A done step whose inputs changed since: which, since when, in words. */
export type AgentChanged = { id: string; label: string; since: string; changed: string[] }

/** The done steps the map flags (`changed` in the view), for `map status` and get_build_map. */
export function changedOf(view: BuildMapView): AgentChanged[] {
	return Object.values(view.nodes).flatMap((step): AgentChanged[] => {
		const node = step.changed ? buildNodeById(step.id) : undefined
		return node && step.changed
			? [
					{
						id: node.id,
						label: node.label,
						since: step.changed.since,
						changed: step.changed.inputs.map((kind) => BUILD_INPUT_WORDS[kind]),
					},
				]
			: []
	})
}

/**
 * Take the flag off a done step whose inputs changed (plan phase 2h): it was
 * run again, or the change does not touch it. `facts`: the project as it
 * stands, read by the caller; the new baseline is taken from it.
 */
export async function keepStep(
	home: string,
	input: { node: string; agent: string; note?: string },
	facts: BuildFacts,
): Promise<BuildMapState> {
	return updateMapState(home, (state) =>
		keepBuildStep(state, deriveBuildMap(state, facts), {
			node: input.node,
			by: input.agent,
			...(input.note ? { note: input.note } : {}),
			inputs: facts.inputs,
			at: new Date().toISOString(),
		}),
	)
}

/**
 * Record that the author said in the chat a task of their own is done (a store
 * account exists, the form is made): the task they would mark on the map,
 * closed on their word, with their words kept in the journal and the agent
 * that wrote them down. The map draws it like the author's own mark.
 */
export async function confirmFromChat(
	home: string,
	input: { node: string; agent: string; words: string; task?: number; undo?: boolean },
): Promise<BuildNodeRecord | undefined> {
	const state = await updateMapState(home, (current) => {
		const node = buildNodeById(input.node)
		const ti = Math.min(current.nodes[input.node]?.ti ?? 0, node?.todos.length ?? 0)
		return confirmBuildTask(current, {
			node: input.node,
			task: input.task ?? (input.undo ? ti - 1 : ti),
			done: !input.undo,
			note: input.words,
			recordedBy: input.agent,
			at: new Date().toISOString(),
		})
	})
	return state.nodes[input.node]
}

/** What starting a step costs the author (buildStepConsent), with the credits left when they are known. */
export function consentOf(id: string, credits?: BuildCredits): BuildConsent | undefined {
	const node = buildNodeById(id)
	return node ? buildStepConsent(node, credits) : undefined
}

/**
 * A step's checklist with `ti` tasks closed: every task (whose it is, whether
 * it is closed) and the one the step is on. `map step` and report_build_step
 * answer with it, so an agent learns what task 1 is without reading the graph.
 */
export function stepTasks(id: string, ti: number): { todos: StepTask[]; current?: StepCurrent } {
	const node = buildNodeById(id)
	const todos = node?.todos ?? []
	const at = todos[ti]
	return {
		todos: todos.map((todo, task) => ({
			task,
			t: todo.t,
			by: todo.a === 'you' ? ('author' as const) : ('agent' as const),
			done: task < ti,
		})),
		...(at
			? {
					current: {
						task: ti,
						t: at.t,
						...(at.a === 'you' ? { byAuthor: true as const } : {}),
						...(at.a === 'you' && node?.material ? { prepare: buildMaterialHow(node) } : {}),
						...(node && buildReviewOnMap(node) && ti === buildReviewTask(node)
							? { agentOwes: buildOfferHow(node) }
							: {}),
					},
				}
			: {}),
	}
}

/**
 * Every step this extension needs, for `map status --json` and get_build_map
 * alike (`steps`): its status, the task it is on and whose that is, who works
 * on it, a re-run, what a done step rests on, and where the owner decides it.
 */
export function stepsOf(nodes: Record<string, BuildNodeView>) {
	return Object.fromEntries(
		Object.values(nodes)
			.filter((node) => node.status !== 'inactive')
			.map((node) => {
				const todo = node.status === 'done' ? undefined : buildNodeById(node.id)?.todos[node.taskIndex]
				return [
					node.id,
					{
						status: node.status,
						...(todo
							? { task: node.taskIndex, current: todo.t, ...(todo.a === 'you' ? { byAuthor: true } : {}) }
							: {}),
						...(node.agent ? { agent: node.agent } : {}),
						...(node.redo ? { redo: true } : {}),
						...(node.basis ? { basis: node.basis } : {}),
						...(node.decide ? { decide: node.decide } : {}),
						...(node.proposed ? { proposed: node.proposed } : {}),
						...(node.route === 'self' && node.value ? { answer: node.value } : {}),
						...(node.waitsOn ? { waitsOn: node.waitsOn } : {}),
						...(node.owes ? { owes: node.owes } : {}),
						...(node.changed ? { changed: node.changed } : {}),
					},
				]
			}),
	)
}

export type StepInput = Omit<BuildStepReport, 'at' | 'where' | 'checked'> & {
	/** Files that show the task done: hashed, so the entry is checked. */
	files?: readonly string[]
	urls?: readonly string[]
	dojo?: readonly string[]
	command?: string
}

/**
 * Report on a step. `view` checks that the step's inputs are done; without it
 * (no project facts) nothing is refused for that. The entry is `checked` when
 * every proof is a file this call hashed.
 */
export async function reportStep(
	home: string,
	from: string,
	input: StepInput,
	view?: BuildMapView,
): Promise<{ record: BuildNodeRecord | undefined; checked: boolean }> {
	const hashed = await evidenceFiles(home, from, input.files ?? [])
	const where: BuildEvidenceWhere[] = [
		...hashed,
		...(input.urls ?? []).map((url) => ({ url })),
		...(input.dojo ?? []).map((dojo) => ({ dojo })),
		...(input.command ? [{ command: input.command }] : []),
	]
	// Keep manual maps working. Once a step has actual browser reports,
	// its final task also needs current evidence for every selected target.
	const target =
		input.state === 'done' && (input.node === 'build' || input.node === 'matrix')
			? buildNodeById(input.node)
			: undefined
	const finalTask = target ? target.todos.length - 1 : -1
	const revision = (state: BuildMapState) =>
		JSON.stringify([state.settings.browsers, state.evidence.build, state.evidence.matrix])
	let verified: string | undefined
	if (target) {
		const { state } = await readMapState(home)
		if ((input.task ?? state.nodes[input.node]?.ti ?? 0) === finalTask) {
			verified = revision(state)
			const mode = input.node === 'matrix' ? 'run' : 'smoke'
			const settings =
				view?.settings ??
				deriveBuildMap(state, await readFileFacts(home, await projectCheckouts(home))).settings
			const checks = await browserChecks(home, state, settings)
			if (checks?.rows.some((row) => row.mode === mode)) {
				const missing = mode === 'run' ? checks.missing : checks.missingSmoke
				if (!checks.targets.length || missing.length)
					throw new Error(
						`A current full ${mode} result is missing for ${missing.join(', ') || 'the target browsers'}. See browserChecks.`,
					)
				for (const row of checks.rows) {
					if (
						row.mode === mode &&
						row.eligible &&
						!where.some((w) => 'file' in w && w.sha256 === row.reportHash)
					)
						where.push({ file: row.report, sha256: row.reportHash })
				}
			}
		}
	}
	const checked = where.length > 0 && where.every((w) => 'file' in w && Boolean(w.sha256))
	const { files: _files, urls: _urls, dojo: _dojo, command: _command, ...report } = input
	const state = await updateMapState(home, (current) => {
		if (
			target &&
			(input.task ?? current.nodes[input.node]?.ti ?? 0) === finalTask &&
			verified !== revision(current)
		)
			throw new Error('Browser evidence changed while closing the step. Read the map and try again.')
		return reportBuildStep(current, view, { ...report, where, checked, at: new Date().toISOString() })
	})
	return { record: state.nodes[input.node], checked }
}

export type VariantInput = { label: string; preview: string; image?: string }

/** Offer the author variants to choose from; files are resolved against `from`. */
export async function openReview(
	home: string,
	from: string,
	input: { node: string; agent: string; variants: readonly VariantInput[] },
	view?: BuildMapView,
): Promise<BuildReview> {
	const variants: VariantInput[] = []
	for (const variant of input.variants)
		variants.push({
			label: variant.label,
			preview: await resolveReviewFile(home, from, variant.preview, { set: true }),
			...(variant.image ? { image: await resolveReviewFile(home, from, variant.image) } : {}),
		})
	const state = await updateMapState(home, (current) =>
		openBuildReview(current, view, {
			node: input.node,
			agent: input.agent,
			variants,
			at: new Date().toISOString(),
		}),
	)
	return state.reviews[input.node]
}

/** Record the author's answer from the chat: the variant they picked, or what to change. */
export async function answerReview(
	home: string,
	input: { node: string; agent: string; choice?: string; redo?: string; round?: number },
	view?: BuildMapView,
): Promise<BuildReview> {
	const state = await updateMapState(home, (current) =>
		answerBuildReview(current, view, { ...input, via: 'chat', at: new Date().toISOString() }),
	)
	return state.reviews[input.node]
}

export type ReviewAnswer = {
	node: string
	round: number
	status: BuildReview['status']
	/** The variant picked. */
	choice?: { id: string; label: string; preview: string; image?: string }
	/** What to change, in the author's words. */
	feedback?: string
	via?: 'map' | 'chat'
}

export function reviewAnswer(node: string, review: BuildReview): ReviewAnswer {
	const choice = review.status === 'picked' ? review.variants.find((v) => v.id === review.choice) : undefined
	return {
		node,
		round: review.round,
		status: review.status,
		...(choice ? { choice } : {}),
		...(review.status === 'redo' && review.feedback ? { feedback: review.feedback } : {}),
		...(review.via && review.status !== 'waiting' ? { via: review.via } : {}),
	}
}

/**
 * Wait until the author answers the review of `node`, reading the state file
 * every `pollMs` (no map server needed). Resolves at once when it is answered
 * already; with `timeoutMs`, resolves with the review still waiting once that
 * passes.
 */
export async function waitForReview(
	home: string,
	node: string,
	options: { timeoutMs?: number; pollMs?: number; signal?: AbortSignal } = {},
): Promise<ReviewAnswer> {
	const pollMs = options.pollMs ?? 1_000
	const deadline = options.timeoutMs ? Date.now() + options.timeoutMs : Number.POSITIVE_INFINITY
	for (;;) {
		const read = await readMapState(home)
		if (read.problem) throw new Error(`Cannot read the build map: ${read.problem}`)
		const review = read.state.reviews[node]
		if (!review) throw new Error(`No review is open on "${node}": open one with the variants first.`)
		if (review.status !== 'waiting' || Date.now() >= deadline || options.signal?.aborted)
			return reviewAnswer(node, review)
		await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, Math.max(0, deadline - Date.now()))))
	}
}

/**
 * Propose the answer to a step the author answers on the map (`manual.answer`:
 * the idea, the surfaces, the stores, the pricing model): what they said in the
 * chat, or a recommendation. The step waits on the author with the value filled
 * in; `value: null` withdraws the proposal.
 */
export async function proposeAnswer(
	home: string,
	input: { node: string; value: string | null; agent: string; note?: string },
): Promise<BuildMapState> {
	return updateMapState(home, (current) =>
		proposeBuildAnswer(current, { ...input, at: new Date().toISOString() }),
	)
}

/** What the author did on the map while an agent waited, and where to wait from next. */
export type AuthorWait = {
	/** Whether the author did anything in the window. */
	answered: boolean
	/** Pass as `since` to the next wait: nothing before it is reported again. */
	cursor: string
	answers: BuildAuthorAnswer[]
}

/** The time of the newest entry in the map's log, or now: the `since` for a wait that starts here. */
export function mapCursor(state: BuildMapState): string {
	return state.log[0]?.t ?? new Date().toISOString()
}

/**
 * Wait until the author does something on the map — answers a step, marks a
 * task, skips, switches a module, picks a variant — reading the state file
 * every `pollMs` (no map server needed). `node` narrows it to one step.
 * `since`: report what happened after that time (a `cursor` from an earlier
 * wait or read). Without it the wait starts now, except that with `node` the
 * author's answer counts when it is the newest thing on that step: an author
 * who answered before the agent began to wait is not missed. With `timeoutMs`,
 * resolves with `answered: false` once that passes.
 */
export async function waitForAuthor(
	home: string,
	options: { node?: string; since?: string; timeoutMs?: number; pollMs?: number; signal?: AbortSignal } = {},
): Promise<AuthorWait> {
	const pollMs = options.pollMs ?? 1_000
	const deadline = options.timeoutMs ? Date.now() + options.timeoutMs : Number.POSITIVE_INFINITY
	if (options.node && !buildNodeById(options.node))
		throw new Error(`There is no build step "${options.node}".`)
	let since = options.since
	for (;;) {
		const read = await readMapState(home)
		if (read.problem) throw new Error(`Cannot read the build map: ${read.problem}`)
		const mine = (answer: BuildAuthorAnswer) => !options.node || answer.node === options.node
		if (since === undefined) {
			const newest = options.node ? read.state.log.find((entry) => entry.node === options.node) : undefined
			if (newest?.who === 'you') {
				const answers = buildAuthorAnswers(read.state).filter(
					(answer) => mine(answer) && answer.t === newest.t,
				)
				if (answers.length) return { answered: true, cursor: newest.t, answers }
			}
			since = mapCursor(read.state)
		}
		const answers = buildAuthorAnswers(read.state, since).filter(mine)
		if (answers.length) return { answered: true, cursor: answers[answers.length - 1].t, answers }
		if (Date.now() >= deadline || options.signal?.aborted)
			return { answered: false, cursor: since, answers: [] }
		await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, Math.max(0, deadline - Date.now()))))
	}
}
