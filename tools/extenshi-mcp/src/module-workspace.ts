import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createTwoFilesPatch } from 'diff'
import { UserError } from 'fastmcp'
import { assertInsideWorkspace } from './workspace-path.js'

type FileState = { text: string; mode: number; ino: number }
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'

export function projectRoot(cwd: string, dir: string) {
	const root = fs.realpathSync(cwd)
	const resolved = assertInsideWorkspace(dir, root)
	if (path.resolve(root, dir) !== resolved || !fs.statSync(resolved).isDirectory())
		throw new UserError('Expected a directory without symlinks inside the workspace.')
	return resolved
}

// Recheck every ancestor, including directories that did not exist at preview.
export function readWorkspaceAsset(root: string, relative: string, maxBytes: number) {
	const parts = relative.split('/')
	if (
		parts.some(
			(part) => !/^[_a-zA-Z0-9][a-zA-Z0-9_ .-]*$/.test(part) || part.endsWith('.') || part.endsWith(' '),
		)
	)
		throw new UserError('Unsafe extension file path.')
	if (fs.realpathSync(root) !== root) throw new UserError('The extension directory changed.')
	let current = root
	for (const [index, part] of parts.entries()) {
		current = path.join(current, part)
		let stat: fs.Stats
		try {
			stat = fs.lstatSync(current)
		} catch (e) {
			if (missing(e)) return null
			throw e
		}
		if (stat.isSymbolicLink()) throw new UserError(`Symlink refused: ${relative}`)
		if (index < parts.length - 1) {
			if (!stat.isDirectory()) throw new UserError(`Not a directory: ${part}`)
			continue
		}
		if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes)
			throw new UserError(`Expected a regular file up to ${maxBytes / 1024} KiB: ${relative}`)
		const fd = fs.openSync(current, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
		try {
			const currentStat = fs.fstatSync(fd)
			if (
				!currentStat.isFile() ||
				currentStat.ino !== stat.ino ||
				currentStat.dev !== stat.dev ||
				currentStat.nlink !== 1 ||
				currentStat.size > maxBytes
			)
				throw new UserError('File changed during read.')
			return { bytes: fs.readFileSync(fd), mode: stat.mode & 0o777, ino: stat.ino }
		} finally {
			fs.closeSync(fd)
		}
	}
	return null
}

function inspect(root: string, relative: string): FileState | null {
	const asset = readWorkspaceAsset(root, relative, 512 * 1024)
	if (!asset) return null
	const { bytes, mode, ino } = asset
	const text = bytes.toString('utf8')
	if (text.includes('\0') || !Buffer.from(text).equals(bytes))
		throw new UserError(`Expected UTF-8: ${relative}`)
	return { text, mode, ino }
}

export class ModuleWorkspace {
	private readonly original = new Map<string, FileState | null>()
	readonly changes = new Map<string, string>()
	readonly conflicts: Array<{ path: string; reason: string }> = []
	constructor(readonly root: string) {}
	read(file: string) {
		if (!this.original.has(file)) this.original.set(file, inspect(this.root, file))
		return this.changes.get(file) ?? this.original.get(file)?.text ?? null
	}
	conflict(file: string, reason: string) {
		this.conflicts.push({ path: file, reason })
	}
	edit(file: string, text: string) {
		if (Buffer.byteLength(text) > 512 * 1024) throw new UserError(`Result exceeds 512 KiB: ${file}`)
		if (this.read(file) !== text) this.changes.set(file, text)
	}
	create(file: string, text: string) {
		const before = this.read(file)
		if (before === null) this.edit(file, text)
		else if (before !== text) this.conflict(file, 'A different file already exists. It will be preserved.')
	}
	preview() {
		const files = []
		let size = 0
		for (const [file, text] of this.changes) {
			const old = this.original.get(file)
			const diff = createTwoFilesPatch(
				old ? `a/${file}` : '/dev/null',
				`b/${file}`,
				old?.text ?? '',
				text,
				undefined,
				undefined,
				{ context: 2, maxEditLength: 2000 },
			)
			size += Buffer.byteLength(diff ?? '')
			if (!diff || size > 128 * 1024)
				throw new UserError('Diff too large to review. Plan fewer modules or split the source files.')
			files.push({ path: file, action: old ? 'update' : 'create', diff })
		}
		return files
	}
	private check(file: string) {
		const before = this.original.get(file)
		const current = inspect(this.root, file)
		if (before?.text !== current?.text || before?.mode !== current?.mode || before?.ino !== current?.ino)
			throw new UserError(`${file} changed after preview. Create a fresh plan.`)
	}
	// Synchronous commit serializes local tool calls. Stage adjacent files first,
	// publish new paths without clobbering and switch the manifest last.
	commit() {
		if (this.conflicts.length) throw new UserError('Resolve conflicts and preview again.')
		const temp = new Map<string, string>()
		const createdDirs: string[] = []
		const written: string[] = []
		const paths = [...this.changes.keys()].sort(
			(a, b) => Number(a === 'manifest.json') - Number(b === 'manifest.json'),
		)
		try {
			for (const file of this.original.keys()) this.check(file)
			for (const file of paths) {
				this.check(file)
				const target = path.join(this.root, file)
				const dir = path.dirname(target)
				let parent = this.root
				for (const segment of file.split('/').slice(0, -1)) {
					parent = path.join(parent, segment)
					if (!fs.existsSync(parent)) {
						fs.mkdirSync(parent)
						createdDirs.push(parent)
					}
					if (!fs.lstatSync(parent).isDirectory()) throw new UserError('Unsafe output directory.')
				}
				const tmp = path.join(dir, `.extenshi-${randomUUID()}`)
				const fd = fs.openSync(tmp, 'wx', 0o600)
				temp.set(file, tmp)
				try {
					fs.writeFileSync(fd, this.changes.get(file) ?? '')
					fs.fchmodSync(fd, this.original.get(file)?.mode ?? 0o644)
				} finally {
					fs.closeSync(fd)
				}
			}
			for (const file of this.original.keys()) this.check(file)
			for (const [file, tmp] of temp) {
				this.check(file)
				const target = path.join(this.root, file)
				if (this.original.get(file)) fs.renameSync(tmp, target)
				else fs.linkSync(tmp, target)
				written.push(file)
			}
			return written
		} catch (error) {
			const failed = []
			for (const file of written.reverse()) {
				try {
					const target = path.join(this.root, file)
					const before = this.original.get(file)
					if (!before) fs.unlinkSync(temp.get(file) as string)
					if (inspect(this.root, file)?.text !== this.changes.get(file)) {
						failed.push(file)
						continue
					}
					if (before) fs.writeFileSync(target, before.text)
					else fs.unlinkSync(target)
				} catch {
					failed.push(file)
				}
			}
			if (failed.length) throw new UserError(`Could not roll back all writes. Inspect ${failed.join(', ')}`)
			throw error
		} finally {
			for (const tmp of temp.values()) fs.rmSync(tmp, { force: true })
			for (const dir of createdDirs.reverse()) {
				try {
					fs.rmdirSync(dir)
				} catch {
					/* Keep populated directories. */
				}
			}
		}
	}
}
