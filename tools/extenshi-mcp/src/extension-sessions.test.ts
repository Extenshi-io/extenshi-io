import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExtensionSessions, testEndpoints } from './extension-sessions.js'

function handle() {
	return {
		browser: 'chromium',
		browserVersion: '156',
		sha256: 'abc',
		close: vi.fn(async () => {}),
		inspect: vi.fn(async () => ({ pages: [] })),
	}
}
const signal = new AbortController().signal
afterEach(() => {
	vi.useRealTimers()
})

describe('per-connection browser lifetime', () => {
	it('isolates connections, reserves slots during launch and refuses use after stop', async () => {
		const owner = new ExtensionSessions()
		const stranger = new ExtensionSessions()
		const first = handle()
		const a = owner.start(signal, async () => first)
		const b = owner.start(signal, async () => handle())
		await expect(owner.start(signal, async () => handle())).rejects.toThrow(/Two sessions/)
		const { sessionId } = await a
		await b
		await expect(stranger.inspect(sessionId, signal)).rejects.toThrow(/another connection/)
		await expect(stranger.stop(sessionId)).rejects.toThrow()
		await owner.stop(sessionId)
		await expect(owner.inspect(sessionId, signal)).rejects.toThrow()
		await owner.shutdown()
		expect(first.close).toHaveBeenCalledOnce()
	})
	it('serializes reads and refreshes the idle timer after a completed operation', async () => {
		vi.useFakeTimers()
		const sessions = new ExtensionSessions()
		const tab = handle()
		let active = 0
		tab.inspect.mockImplementation(async () => {
			expect(++active).toBe(1)
			await Promise.resolve()
			active--
			return { pages: [] }
		})
		const { sessionId, idleMs } = await sessions.start(signal, async () => tab)
		await vi.advanceTimersByTimeAsync(idleMs - 1)
		await Promise.all([sessions.inspect(sessionId, signal), sessions.inspect(sessionId, signal)])
		await vi.advanceTimersByTimeAsync(idleMs - 1)
		expect(tab.close).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(1)
		expect(tab.close).toHaveBeenCalledOnce()
		await expect(sessions.inspect(sessionId, signal)).rejects.toThrow()
	})
	it('releases failed launches, disconnects and aborted starts', async () => {
		const sessions = new ExtensionSessions()
		await expect(
			sessions.start(signal, async () => {
				throw new Error('failed')
			}),
		).rejects.toThrow('failed')
		const tab = handle()
		let disconnect!: () => void
		const { sessionId } = await sessions.start(signal, async (_, cb) => {
			disconnect = cb
			return tab
		})
		disconnect()
		await expect(sessions.inspect(sessionId, signal)).rejects.toThrow()
		expect(tab.close).toHaveBeenCalledOnce()
		const canceled = handle()
		const ctrl = new AbortController()
		await expect(
			sessions.start(ctrl.signal, async (lifetime) => {
				ctrl.abort()
				expect(lifetime.aborted).toBe(true)
				return canceled
			}),
		).rejects.toThrow()
		expect(canceled.close).toHaveBeenCalledOnce()
		await sessions.shutdown()
	})
	it('drains pending starts on connection loss and rejects late requests', async () => {
		const sessions = new ExtensionSessions()
		const tab = handle()
		const result = sessions.start(signal, async (lifetime) => {
			await Promise.resolve()
			expect(lifetime.aborted).toBe(true)
			return tab
		})
		await Promise.resolve()
		await sessions.shutdown()
		await expect(result).rejects.toThrow()
		expect(tab.close).toHaveBeenCalledOnce()
		await expect(sessions.start(signal, async () => handle())).rejects.toThrow()
	})
})

it('uses the operator setting and the installed CLI to advertise only available session actions', async () => {
	const denied = new ExtensionSessions()
	const enabled = new ExtensionSessions({ capture: true })
	const tab = {
		...handle(),
		capture: vi.fn(async () => null),
		logs: vi.fn(async (cursor: number) => ({ nextCursor: cursor })),
	}
	const restricted = await denied.start(signal, async () => tab)
	expect(restricted.actions).not.toContain('capture_extension')
	await expect(denied.capture(restricted.sessionId, signal, 'p1')).rejects.toThrow(/operator/)
	expect(tab.capture).not.toHaveBeenCalled()
	await denied.shutdown()
	const old = await enabled.start(signal, async () => handle())
	expect(old.actions).toEqual(['inspect_extension', 'stop_extension_session'])
	await expect(enabled.logs(old.sessionId, signal, 0)).rejects.toThrow(/0.66.0/)
	await expect(enabled.capture(old.sessionId, signal, 'p1')).rejects.toThrow(/0.66.0/)
	await expect(enabled.inspect(old.sessionId, signal)).resolves.toEqual({ pages: [] })
	const active = await enabled.start(signal, async () => tab)
	expect(active.actions).toContain('capture_extension')
	await expect(enabled.capture(active.sessionId, signal, 'p9')).rejects.toThrow(/unavailable/)
	await expect(enabled.logs(active.sessionId, signal, 7)).resolves.toEqual({ nextCursor: 7 })
	expect(tab.capture).toHaveBeenCalledWith('p9')
	await enabled.shutdown()
})

it('separates read, capture and action permissions and rejects foreign IDs', async () => {
	const owner = new ExtensionSessions({ interact: true })
	const reader = new ExtensionSessions({ capture: true })
	const tab = {
		...handle(),
		assert: vi.fn(async () => ({ status: 'passed' })),
		interact: vi.fn(async () => ({ status: 'passed' })),
	}
	const a = await owner.start(signal, async () => tab)
	const b = await reader.start(signal, async () => tab)
	expect(a.actions).toContain('interact_extension')
	expect(b.actions).not.toContain('interact_extension')
	expect(b.actions).toContain('assert_extension')
	const open = { kind: 'open' as const, surface: 'options' as const }
	await expect(reader.interact(b.sessionId, signal, open)).rejects.toThrow(/operator/)
	await expect(owner.interact(b.sessionId, signal, open)).rejects.toThrow(/another connection/)
	await expect(
		reader.assert(b.sessionId, signal, 'p1', { kind: 'expectText', text: 'ok' }),
	).resolves.toMatchObject({ status: 'passed' })
	await owner.interact(a.sessionId, signal, open)
	expect(tab.interact).toHaveBeenCalledOnce()
	const legacy = await owner.start(signal, async () => handle())
	await expect(owner.interact(legacy.sessionId, signal, open)).rejects.toThrow(/0.67/)
	await expect(
		owner.assert(legacy.sessionId, signal, 'p1', { kind: 'expectText', text: 'ok' }),
	).rejects.toThrow(/0.67/)
	await owner.shutdown()
	await reader.shutdown()
})

it('closes the profile on cancellation of an in-flight action without replaying it', async () => {
	const sessions = new ExtensionSessions({ interact: true })
	const cancel = new AbortController()
	const tab = {
		...handle(),
		interact: vi.fn(async () => {
			cancel.abort()
			return { status: 'passed' }
		}),
	}
	const { sessionId } = await sessions.start(signal, async () => tab)
	await expect(
		sessions.interact(sessionId, cancel.signal, { kind: 'open', surface: 'popup' }),
	).rejects.toThrow()
	await expect(sessions.inspect(sessionId, signal)).rejects.toThrow()
	expect(tab.interact).toHaveBeenCalledOnce()
	expect(tab.close).toHaveBeenCalledOnce()
})

it('offers reload only for enabled directory sessions and serializes inspection after reload', async () => {
	const sessions = new ExtensionSessions({ interact: true })
	const reader = new ExtensionSessions()
	const order: string[] = []
	const tab = {
		...handle(),
		reload: vi.fn(async (waitMs?: number) => {
			order.push('start')
			await Promise.resolve()
			order.push('ready')
			return { status: 'reloaded', waitMs }
		}),
		inspect: vi.fn(async () => {
			order.push('inspect')
			return { pages: [] }
		}),
	}
	const enabled = await sessions.start(signal, async () => tab)
	const fixed = await sessions.start(signal, async () => handle())
	const disabled = await reader.start(signal, async () => tab)
	expect(enabled.actions).toContain('reload_extension')
	expect(fixed.actions).not.toContain('reload_extension')
	expect(disabled.actions).not.toContain('reload_extension')
	await expect(reader.reload(disabled.sessionId, signal)).rejects.toThrow(/operator/)
	await expect(sessions.reload(disabled.sessionId, signal)).rejects.toThrow(/another connection/)
	await expect(sessions.reload(fixed.sessionId, signal)).rejects.toThrow(/ZIP/)
	await expect(sessions.inspect(fixed.sessionId, signal)).resolves.toEqual({ pages: [] })
	const [reply] = await Promise.all([
		sessions.reload(enabled.sessionId, signal, 900),
		sessions.inspect(enabled.sessionId, signal),
	])
	expect(reply).toMatchObject({ status: 'reloaded', waitMs: 900 })
	expect(order).toEqual(['start', 'ready', 'inspect'])
	expect(tab.reload).toHaveBeenCalledOnce()
	await sessions.shutdown()
	await reader.shutdown()
})

it('closes the profile after a failed browser reload without leaking the underlying error', async () => {
	const sessions = new ExtensionSessions({ interact: true })
	const tab = {
		...handle(),
		reload: async () => {
			throw new Error('private')
		},
	}
	const { sessionId } = await sessions.start(signal, async () => tab)
	await expect(sessions.reload(sessionId, signal)).rejects.toThrow(/Start a new extension session/)
	await expect(sessions.inspect(sessionId, signal)).rejects.toThrow()
	expect(tab.close).toHaveBeenCalledOnce()
})

it('serializes build checks, coalesces ticks and stops polling after shutdown', async () => {
	vi.useFakeTimers()
	const sessions = new ExtensionSessions({ interact: true })
	let finish = () => {}
	const active = new Promise<void>((resolve) => {
		finish = resolve
	})
	const tab = { ...handle(), reload: vi.fn(), pollBuild: vi.fn(async () => active) }
	const start = await sessions.start(signal, async () => tab, true)
	expect(start.autoReload).toBe(true)
	await vi.advanceTimersByTimeAsync(500)
	const inspect = sessions.inspect(start.sessionId, signal)
	await vi.advanceTimersByTimeAsync(2000)
	expect(tab.inspect).not.toHaveBeenCalled()
	finish()
	await inspect
	expect(tab.pollBuild).toHaveBeenCalledOnce()
	await sessions.shutdown()
	await vi.advanceTimersByTimeAsync(1000)
	expect(tab.pollBuild).toHaveBeenCalledOnce()
	expect(tab.close).toHaveBeenCalledOnce()
})

it('requires explicit autoReload, interactions and a compatible directory session', async () => {
	vi.useFakeTimers()
	const sessions = new ExtensionSessions({ interact: true })
	const tab = { ...handle(), reload: vi.fn(), pollBuild: vi.fn() }
	await sessions.start(signal, async () => tab)
	await vi.advanceTimersByTimeAsync(1000)
	expect(tab.pollBuild).not.toHaveBeenCalled()
	await expect(sessions.start(signal, async () => handle(), true)).rejects.toThrow(/directory/)
	await expect(new ExtensionSessions().start(signal, async () => tab, true)).rejects.toThrow(/interactive/)
	await sessions.shutdown()
})

it('does not renew the idle timeout when builds arrive', async () => {
	vi.useFakeTimers()
	const sessions = new ExtensionSessions({ interact: true })
	const tab = { ...handle(), reload: vi.fn(), pollBuild: vi.fn(async () => {}) }
	const { idleMs } = await sessions.start(signal, async () => tab, true)
	await vi.advanceTimersByTimeAsync(idleMs)
	expect(tab.pollBuild).toHaveBeenCalled()
	expect(tab.close).toHaveBeenCalledOnce()
	expect(vi.getTimerCount()).toBe(0)
})

it('keeps diagnostic storage reads opt-in, exact and confined to the connection', async () => {
	const sessions = new ExtensionSessions({ storageKeys: ['local:theme', 'session:count'] })
	const other = new ExtensionSessions()
	const tab = { ...handle(), diagnostics: vi.fn(async (keys: readonly string[]) => ({ keys })) }
	const { sessionId, actions } = await sessions.start(signal, async () => tab)
	expect(actions).toContain('get_extension_diagnostics')
	const legacy = await sessions.start(signal, async () => handle())
	expect(legacy.actions).not.toContain('get_extension_diagnostics')
	await expect(sessions.diagnostics(legacy.sessionId, signal)).rejects.toThrow(/0\.70/)
	await expect(other.diagnostics(sessionId, signal)).rejects.toThrow(/connection/)
	const denied = await other.start(signal, async () => tab)
	await expect(other.diagnostics(denied.sessionId, signal, ['local:theme'])).rejects.toThrow(/operator/)
	for (const keys of [['local:theme', 'sync:theme'], ['session:Count'], ['local:theme.extra']])
		await expect(sessions.diagnostics(sessionId, signal, keys)).rejects.toThrow(/operator/)
	expect(tab.diagnostics).not.toHaveBeenCalled()
	expect(await sessions.diagnostics(sessionId, signal)).toEqual({ keys: [] })
	expect(await sessions.diagnostics(sessionId, signal, ['local:theme', 'local:theme'])).toEqual({
		keys: ['local:theme'],
	})
	await sessions.shutdown()
	await other.shutdown()
})

it('resolves exact operator aliases and rejects malformed endpoint settings as a whole', () => {
	const url = 'http://127.0.0.1:8000/test'
	expect(testEndpoints(JSON.stringify({ fixture: url })).get('fixture')).toBe(url)
	for (const raw of [
		'{',
		'[]',
		'null',
		...['file:///tmp/x', 'https://x:y@host/', `${url}?s=1`, `${url}#x`, `${url}*`, 42].map((other) =>
			JSON.stringify({ fixture: url, other }),
		),
	])
		expect(testEndpoints(raw).size).toBe(0)
})

it('requires separate operator approval for test writes and faults on the owning connection', async () => {
	const url = 'http://localhost:9000/profile'
	const sessions = new ExtensionSessions({
		interact: true,
		overrideKeys: ['local:theme'],
		endpoints: new Map([['api', url]]),
	})
	const reader = new ExtensionSessions({ interact: true, storageKeys: ['local:theme'] })
	const denied = new ExtensionSessions({ overrideKeys: ['local:theme'] })
	const tab = { ...handle(), override: vi.fn(async () => ({ status: 'applied' })) }
	const a = await sessions.start(signal, async () => tab)
	const b = await reader.start(signal, async () => tab)
	const c = await denied.start(signal, async () => tab)
	const edge = await sessions.start(signal, async () => ({ ...tab, browser: 'edge' }))
	const storage = [{ selector: 'local:theme', value: 'dark' }]
	const action = { kind: 'apply' as const, storage, network: { endpoint: 'api', effect: 'abort' as const } }
	expect(a.actions).toContain('set_extension_overrides')
	for (const s of [b, c, edge]) expect(s.actions).not.toContain('set_extension_overrides')
	await expect(sessions.override(edge.sessionId, signal, action)).resolves.toMatchObject({
		status: 'unsupported',
	})
	await expect(sessions.override(b.sessionId, signal, action)).rejects.toThrow(/connection/)
	await expect(reader.override(b.sessionId, signal, action)).rejects.toThrow(/operator/)
	await expect(denied.override(c.sessionId, signal, action)).rejects.toThrow(/operator/)
	await expect(
		sessions.override(a.sessionId, signal, {
			...action,
			storage: [...storage, { selector: 'session:theme', value: true }],
		}),
	).rejects.toThrow(/OVERRIDE_KEYS/)
	await expect(
		sessions.override(a.sessionId, signal, { ...action, network: { endpoint: 'other', effect: 'abort' } }),
	).rejects.toThrow(/TEST_ENDPOINTS/)
	expect(tab.override).not.toHaveBeenCalled()
	await sessions.override(a.sessionId, signal, action)
	expect(tab.override).toHaveBeenCalledWith(action, url)
	await sessions.override(a.sessionId, signal, { kind: 'reset' })
	expect(tab.override).toHaveBeenLastCalledWith({ kind: 'reset' })
	await Promise.all([sessions.shutdown(), reader.shutdown(), denied.shutdown()])
})
