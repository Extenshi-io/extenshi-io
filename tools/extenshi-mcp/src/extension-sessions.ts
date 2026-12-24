import { randomUUID } from 'node:crypto'
import { UserError } from 'fastmcp'
import type { OverrideAction, SessionAction, SessionCheck } from './testing-tools.js'

// The operator names exact test URLs outside of the workspace. Tool calls use
// aliases only. Reject the entire configuration on malformed input.
export function testEndpoints(raw?: string) {
	const entries = new Map<string, string>()
	if (!raw) return entries
	try {
		const parsed: unknown = JSON.parse(raw)
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return entries
		for (const [alias, text] of Object.entries(parsed)) {
			if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(alias) || typeof text !== 'string')
				return new Map<string, string>()
			const url = new URL(text)
			if (
				!['http:', 'https:'].includes(url.protocol) ||
				url.username ||
				url.password ||
				url.href !== url.origin + url.pathname ||
				text.includes('*')
			)
				return new Map<string, string>()
			entries.set(alias, url.href)
		}
		return entries
	} catch {
		return new Map<string, string>()
	}
}

export interface ExtensionSession {
	browser: string
	browserVersion: string
	sha256: string
	inspect(): Promise<unknown>
	pollBuild?(): Promise<void>
	reload?(waitMs?: number): Promise<unknown>
	openSite?(url: string): Promise<unknown>
	interact?(action: Exclude<SessionAction, { kind: 'openSite' }>): Promise<unknown>
	assert?(pageId: string, check: SessionCheck, timeoutMs?: number): Promise<unknown>
	override?(action: OverrideAction, endpoint?: string): Promise<unknown>
	diagnostics?(storageKeys: readonly string[]): Promise<unknown>
	logs?(cursor: number): Promise<unknown>
	capture?(pageId: string): Promise<{ id: string; surface: string; presentation: 'tab'; png: Buffer } | null>
	close(): Promise<void>
}

const unsupportedFirefox = { status: 'unsupported', browser: 'firefox' } as const
interface Slot {
	browser?: string
	firefoxInteractive?: boolean
	lifetime: AbortController
	ready: Promise<ExtensionSession>
	queue: Promise<void>
	timer?: NodeJS.Timeout
	poll?: NodeJS.Timeout
	closing?: Promise<void>
}

const idleMs = 5 * 60_000
const missing = () =>
	new UserError('Session ended or belongs to another connection. Start a new extension session.')

/** One instance per stdio transport, bound to its launch directory. */
export class ExtensionSessions {
	private slots = new Map<string, Slot>()
	private stopped = false

	constructor(
		private readonly policy: {
			capture?: boolean
			interact?: boolean
			storageKeys?: readonly string[]
			overrideKeys?: readonly string[]
			endpoints?: ReadonlyMap<string, string>
			pages?: ReadonlyMap<string, string>
		} = {},
	) {}
	private get allowOverrides() {
		return this.allowInteractions && Boolean(this.policy.overrideKeys?.length || this.policy.endpoints?.size)
	}
	get allowInteractions() {
		return this.policy.interact === true
	}

	private arm(id: string, slot: Slot, ms: number) {
		clearTimeout(slot.timer)
		slot.timer = setTimeout(() => {
			void this.close(id, slot).catch(() => {})
		}, ms)
		slot.timer.unref()
	}

	private close(id: string, slot: Slot) {
		if (!slot.closing) {
			clearTimeout(slot.timer)
			clearInterval(slot.poll)
			// Publish the promise before aborting: context.close also reports disconnect.
			slot.closing = slot.ready
				.then(
					(session) => session.close(),
					() => {},
				)
				.finally(() => this.slots.delete(id))
			slot.lifetime.abort()
		}
		return slot.closing
	}

	async start(
		signal: AbortSignal,
		launch: (lifetime: AbortSignal, disconnected: () => void) => Promise<ExtensionSession>,
		autoReload = false,
	) {
		signal.throwIfAborted()
		if (this.stopped) throw missing()
		if (this.slots.size >= 2)
			throw new UserError('Two sessions are already active. Stop one before starting another.')
		const id = randomUUID()
		const lifetime = new AbortController()
		const cancel = () => {
			void this.close(id, slot).catch(() => {})
		}
		const slot: Slot = {
			lifetime,
			queue: Promise.resolve(),
			ready: Promise.resolve().then(() => {
				lifetime.signal.throwIfAborted()
				return launch(lifetime.signal, cancel)
			}),
		}
		this.slots.set(id, slot)
		this.arm(id, slot, 60_000)
		signal.addEventListener('abort', cancel, { once: true })
		try {
			const {
				browser,
				browserVersion,
				sha256,
				openSite,
				logs,
				capture,
				interact,
				assert,
				reload,
				pollBuild,
				diagnostics,
				override,
			} = await slot.ready
			if (slot.closing) throw missing()
			slot.browser = browser
			slot.firefoxInteractive = browser === 'firefox' && !!interact && this.allowInteractions
			if (autoReload) {
				if (!this.allowInteractions || !reload || !pollBuild)
					throw new UserError('Automatic reload requires an interactive directory session.')
				// At most one poll queued or running. Read the newest notification
				// inside the session queue so a burst cannot starve foreground tools.
				let pending = false
				slot.poll = setInterval(() => {
					if (pending) return
					pending = true
					void this.run(id, lifetime.signal, () => pollBuild(), null)
						.catch(() => {})
						.finally(() => {
							pending = false
						})
				}, 400)
				slot.poll.unref()
			}
			this.arm(id, slot, idleMs)
			return {
				...(autoReload ? { autoReload: true } : {}),
				sessionId: id,
				browser,
				browserVersion,
				sha256,
				idleMs,
				...(slot.firefoxInteractive && openSite && this.policy.pages?.size
					? { testPages: [...this.policy.pages.keys()] }
					: {}),
				actions: [
					'inspect_extension',
					...(logs ? ['get_extension_logs'] : []),
					...(diagnostics ? ['get_extension_diagnostics'] : []),
					...(this.allowOverrides && browser === 'chromium' && override ? ['set_extension_overrides'] : []),
					...(assert ? ['assert_extension'] : []),
					...(this.allowInteractions && interact ? ['interact_extension'] : []),
					...(this.allowInteractions && reload ? ['reload_extension'] : []),
					...(this.policy.capture && capture ? ['capture_extension'] : []),
					'stop_extension_session',
				],
			}
		} catch (error) {
			await this.close(id, slot)
			throw error
		} finally {
			signal.removeEventListener('abort', cancel)
		}
	}

	inspect(id: string, signal: AbortSignal) {
		return this.run(id, signal, (session) => session.inspect())
	}

	override(id: string, signal: AbortSignal, action: OverrideAction) {
		if (this.firefox(id)) return Promise.resolve(unsupportedFirefox)
		return this.mutate(id, signal, (session) => {
			if (session.browser !== 'chromium')
				return Promise.resolve({ status: 'unsupported', browser: session.browser })
			if (!session.override) throw new UserError('Temporary overrides require @extenshi/cli 0.71.0 or later.')
			if (!this.allowOverrides)
				throw new UserError('The operator must enable test keys or endpoints at server launch.')
			if (action.kind === 'reset') return session.override(action)
			if (action.storage?.some(({ selector }) => !this.policy.overrideKeys?.includes(selector)))
				throw new UserError('Only keys approved in EXTENSHI_MCP_OVERRIDE_KEYS can be changed.')
			const endpoint = action.network && this.policy.endpoints?.get(action.network.endpoint)
			if (action.network && !endpoint)
				throw new UserError('Use a test alias approved in EXTENSHI_MCP_TEST_ENDPOINTS.')
			return session.override(action, endpoint)
		})
	}

	private firefox(id: string) {
		const slot = this.slots.get(id)
		return slot?.browser === 'firefox' && !slot.closing
	}

	diagnostics(id: string, signal: AbortSignal, storageKeys: readonly string[] = []) {
		return this.run(id, signal, (session) => {
			if (session.browser === 'firefox') return Promise.resolve(unsupportedFirefox)
			if (!session.diagnostics)
				throw new UserError('Session diagnostics require @extenshi/cli 0.70.0 or later.')
			if (storageKeys.some((key) => !this.policy.storageKeys?.includes(key)))
				throw new UserError(
					'Request only settings approved by the operator in EXTENSHI_MCP_STORAGE_KEYS at server launch.',
				)
			return session.diagnostics([...new Set(storageKeys)])
		})
	}

	logs(id: string, signal: AbortSignal, cursor: number) {
		return this.run(id, signal, (session) => {
			if (session.browser === 'firefox') return Promise.resolve(unsupportedFirefox)
			if (!session.logs) throw new UserError('Session logs require @extenshi/cli 0.66.0 or later.')
			return session.logs(cursor)
		})
	}

	assert(id: string, signal: AbortSignal, pageId: string, check: SessionCheck, timeoutMs?: number) {
		return this.run(id, signal, (session) => {
			if (!session.assert) throw new UserError('Interface checks require @extenshi/cli 0.67.0 or later.')
			return session.assert(pageId, check, timeoutMs)
		})
	}

	async interact(id: string, signal: AbortSignal, action: SessionAction) {
		if (this.firefox(id) && !this.slots.get(id)?.firefoxInteractive) return unsupportedFirefox
		return this.mutate(id, signal, (session) => {
			if (!session.interact) throw new UserError('Interaction requires @extenshi/cli 0.67.0 or later.')
			if (action.kind === 'openSite') {
				if (session.browser !== 'firefox' || !session.openSite)
					return Promise.resolve({ status: 'unsupported', browser: session.browser })
				const url = this.policy.pages?.get(action.alias)
				if (!url) throw new UserError('Use a test page alias approved in EXTENSHI_MCP_TEST_PAGES.')
				return session.openSite(url)
			}
			return session.interact(action)
		})
	}

	reload(id: string, signal: AbortSignal, waitMs?: number) {
		if (this.firefox(id)) return Promise.resolve(unsupportedFirefox)
		return this.mutate(
			id,
			signal,
			(session) => {
				if (!session.reload)
					throw new UserError(
						'Reload requires a session started from a build directory with @extenshi/cli 0.68.0 or later. ZIP sessions are fixed.',
					)
				return session.reload(waitMs)
			},
			60_000,
		)
	}

	private async mutate(
		id: string,
		signal: AbortSignal,
		action: (session: ExtensionSession) => Promise<unknown>,
		timeoutMs?: number,
	) {
		if (!this.allowInteractions)
			throw new UserError('The operator can enable actions with EXTENSHI_MCP_INTERACT=1 at server launch.')
		return this.run(
			id,
			signal,
			async (session) => {
				// Cancellation cannot undo an action. Discard the profile instead of retrying.
				const abort = () => {
					void this.stop(id).catch(() => {})
				}
				signal.throwIfAborted()
				signal.addEventListener('abort', abort, { once: true })
				try {
					return await action(session)
				} finally {
					signal.removeEventListener('abort', abort)
				}
			},
			timeoutMs,
		)
	}

	async capture(id: string, signal: AbortSignal, pageId: string) {
		if (this.firefox(id)) return unsupportedFirefox
		if (!this.policy.capture)
			throw new UserError('The operator can enable screenshots with EXTENSHI_MCP_CAPTURE=1 at server launch.')
		const result = await this.run(id, signal, (session) => {
			if (!session.capture) throw new UserError('Screenshots require @extenshi/cli 0.66.0 or later.')
			return session.capture(pageId)
		})
		if (!result) throw new UserError('This tab is unavailable. Check inspect_extension for current page IDs.')
		return result
	}

	private async run<T>(
		id: string,
		signal: AbortSignal,
		read: (session: ExtensionSession) => Promise<T>,
		timeoutMs: number | null = 15_000,
	) {
		const slot = this.slots.get(id)
		if (!slot || slot.closing) throw missing()
		const result = slot.queue.then(async () => {
			signal.throwIfAborted()
			if (slot.closing) throw missing()
			// Background work must never renew the idle lease.
			if (timeoutMs !== null) this.arm(id, slot, timeoutMs)
			const watchdog =
				timeoutMs === null
					? setTimeout(() => {
							void this.close(id, slot).catch(() => {})
						}, 60_000).unref()
					: undefined
			try {
				const snapshot = await read(await slot.ready)
				if (slot.closing) throw missing()
				return snapshot
			} catch (error) {
				if (error instanceof UserError) throw error
				await this.close(id, slot)
				throw new UserError('Session operation failed. Start a new extension session.')
			} finally {
				clearTimeout(watchdog)
				if (!slot.closing && timeoutMs !== null) this.arm(id, slot, idleMs)
			}
		})
		slot.queue = result.then(
			() => {},
			() => {},
		)
		return result
	}

	async stop(id: string) {
		const slot = this.slots.get(id)
		if (!slot) throw missing()
		await this.close(id, slot)
		return { stopped: true }
	}

	async shutdown() {
		this.stopped = true
		await Promise.allSettled(Array.from(this.slots, ([id, slot]) => this.close(id, slot)))
	}
}
