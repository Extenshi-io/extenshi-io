import { beforeEach, describe, expect, it, vi } from 'vitest'

// A stand-in for FastMCP's session: the module under test only touches the
// prototype's `connect` / `updateAuth` and the `server` getter.
class FakeSession {
	readonly server = { id: Symbol('server') }
	sessionId?: string
	async connect(_transport?: unknown): Promise<void> {}
	updateAuth(_auth: unknown): void {}
}

const instrument = vi.fn()
const useSessionConsent = vi.fn()
vi.mock('fastmcp', () => ({ FastMCPSession: FakeSession }))
vi.mock('@posthog/mcp', () => ({ instrument }))
vi.mock('./telemetry.js', () => ({
	telemetryClient: () => ({}),
	telemetryEnabled: () => true,
	telemetryAnonymousId: () => 'install-id',
	useSessionConsent,
}))

type BeforeSend = (event: { event: string; properties: Record<string, unknown> }) => unknown

const toolCall = () => ({
	event: '$mcp_tool_call',
	properties: {
		$mcp_tool_name: 'get_extension',
		$mcp_is_error: true,
		$mcp_error_type: 'UserError',
		$mcp_error_message: 'No extension with store id abcdefghijklmnopabcdefghijklmnop',
		$mcp_parameters: { store_id: 'abcdefghijklmnopabcdefghijklmnop' },
		$mcp_response: { content: [{ type: 'text', text: 'secret' }] },
		$mcp_intent: 'user goal',
	},
})

/** Fresh module per test: installation is once-per-process by design. */
async function install(opts: {
	surface: string
	perSessionConsent?: boolean
	sessionClass?: { prototype: object }
}) {
	vi.resetModules()
	instrument.mockClear()
	useSessionConsent.mockClear()
	FakeSession.prototype.connect = async () => {}
	FakeSession.prototype.updateAuth = () => {}
	const { instrumentMcpAnalytics } = await import('./mcp-analytics.js')
	instrumentMcpAnalytics(opts)
	const { rememberRequestAuth } = await import('./session-telemetry.js')
	const SessionClass = (opts.sessionClass ?? FakeSession) as typeof FakeSession
	const session = new SessionClass()
	/** Stands in for the HTTP transport: mcp-proxy hands it each raw request. */
	const transport = {
		handled: [] as unknown[],
		handleRequest: undefined as unknown as (request: unknown) => string,
	}
	transport.handleRequest = function (this: unknown, request: unknown) {
		transport.handled.push([this, request])
		return 'handled'
	}
	await session.connect(transport)
	const [server, , options] = instrument.mock.calls[0]
	const prepare = (event = toolCall()) => ({
		...event,
		distinct_id: 'sdk-session',
		properties: { ...event.properties, ...options.eventProperties() },
	})
	return {
		session,
		transport,
		rememberRequestAuth,
		server,
		options,
		prepare,
		beforeSend: ((event) => options.beforeSend(prepare(event))) as BeforeSend,
	}
}

describe('instrumentMcpAnalytics', () => {
	beforeEach(() => instrument.mockClear())

	it('instruments the session server on connect without touching tool schemas or results', async () => {
		const { session, server, options } = await install({ surface: 'mcp' })
		expect(server).toBe(session.server)
		expect(options).toMatchObject({
			context: false,
			captureModel: false,
			enableConversationId: false,
			enableExceptionAutocapture: false,
		})
		expect(options.eventProperties()).toEqual({ surface: 'mcp' })
	})

	it('never sends arguments, results, intent or error messages', async () => {
		const { beforeSend } = await install({ surface: 'mcp' })
		const sent = beforeSend(toolCall()) as { properties: Record<string, unknown> }
		expect(sent.properties).toEqual({
			surface: 'mcp',
			$process_person_profile: false,
			$mcp_tool_name: 'get_extension',
			$mcp_is_error: true,
			$mcp_error_type: 'UserError',
		})
		expect(JSON.stringify(sent)).not.toContain('abcdefghijklmnop')
	})

	it('leaves the local server on the answer saved on this machine', async () => {
		// stdio has no consent screen: telemetry.ts stays off until the CLI has
		// recorded a yes. Only the hosted connector may switch the source.
		await install({ surface: 'mcp' })
		expect(useSessionConsent).not.toHaveBeenCalled()
	})

	describe('with perSessionConsent (hosted connector)', () => {
		it('declares per-connection consent before any session can report', async () => {
			await install({ surface: 'mcp-remote', perSessionConsent: true })
			expect(useSessionConsent).toHaveBeenCalledTimes(1)
			expect(useSessionConsent.mock.invocationCallOrder[0]).toBeLessThan(
				instrument.mock.invocationCallOrder[0],
			)
		})

		it('fails closed until the session auth has consented', async () => {
			const { beforeSend } = await install({ surface: 'mcp-remote', perSessionConsent: true })
			expect(beforeSend(toolCall())).toBeNull()
		})

		it('drops events for a session that declined analytics', async () => {
			const { session, beforeSend } = await install({ surface: 'mcp-remote', perSessionConsent: true })
			session.updateAuth({ userId: 'u1', telemetry: false })
			expect(beforeSend(toolCall())).toBeNull()
		})

		it('sends once consented, and follows a later change of mind', async () => {
			const { session, beforeSend } = await install({ surface: 'mcp-remote', perSessionConsent: true })
			session.updateAuth({ userId: 'u1', telemetry: true })
			expect(beforeSend(toolCall())).not.toBeNull()
			session.updateAuth({ userId: 'u1', telemetry: false })
			expect(beforeSend(toolCall())).toBeNull()
		})

		it('keeps consent per session', async () => {
			const { beforeSend } = await install({ surface: 'mcp-remote', perSessionConsent: true })
			const other = new FakeSession()
			other.updateAuth({ telemetry: true })
			expect(beforeSend(toolCall())).toBeNull()
		})

		describe('on a stateless server, where no updateAuth ever arrives', () => {
			it('takes consent from the auth the host recorded for the request being handled', async () => {
				const { transport, rememberRequestAuth, beforeSend } = await install({
					surface: 'mcp-remote',
					perSessionConsent: true,
				})
				const request = {}
				rememberRequestAuth(request, { userId: 'u1', telemetry: true })
				expect(beforeSend(toolCall())).toBeNull() // not before the request reaches the transport

				expect(transport.handleRequest(request)).toBe('handled')
				expect(transport.handled).toEqual([[transport, request]])
				expect((beforeSend(toolCall()) as { distinct_id: string }).distinct_id).toBe('u1')
			})

			it('stays closed for a recorded refusal, an unrecorded request and another request', async () => {
				const { transport, rememberRequestAuth, beforeSend } = await install({
					surface: 'mcp-remote',
					perSessionConsent: true,
				})
				const declined = {}
				rememberRequestAuth(declined, { userId: 'u1', telemetry: false })
				transport.handleRequest(declined)
				expect(beforeSend(toolCall())).toBeNull()

				rememberRequestAuth({}, { userId: 'u2', telemetry: true }) // someone else's request
				transport.handleRequest({})
				expect(beforeSend(toolCall())).toBeNull()
				expect(transport.handled).toHaveLength(2)
			})

			it('still hands the request over when applying the auth throws', async () => {
				const { session, transport, rememberRequestAuth, beforeSend } = await install({
					surface: 'mcp-remote',
					perSessionConsent: true,
				})
				session.updateAuth = () => {
					throw new Error('session refused the auth')
				}
				const request = {}
				rememberRequestAuth(request, { userId: 'u1', telemetry: true })
				expect(transport.handleRequest(request)).toBe('handled')
				expect(beforeSend(toolCall())).toBeNull()
			})

			it('leaves the transport of a local server alone', async () => {
				const { transport, rememberRequestAuth, beforeSend } = await install({ surface: 'mcp' })
				const request = {}
				rememberRequestAuth(request, { userId: 'u1', telemetry: true })
				transport.handleRequest(request)
				// Local stdio never identifies an account, recorded auth or not.
				expect((beforeSend(toolCall()) as { distinct_id: string }).distinct_id).toBe('install-id')
			})
		})

		it('instruments the session class the host passes, not the one this package resolves', async () => {
			class HostSession extends FakeSession {}
			HostSession.prototype.connect = async () => {}
			HostSession.prototype.updateAuth = () => {}
			const { session, server, beforeSend } = await install({
				surface: 'mcp-remote',
				perSessionConsent: true,
				sessionClass: HostSession,
			})
			expect(session).toBeInstanceOf(HostSession)
			expect(server).toBe(session.server)
			session.updateAuth({ userId: 'u1', telemetry: true })
			expect(beforeSend(toolCall())).not.toBeNull()
		})

		it('reports only a session ID the server could have issued', async () => {
			const { session, options } = await install({ surface: 'mcp-remote', perSessionConsent: true })
			session.sessionId = 'caller-chosen text'
			expect(options.eventProperties()).not.toHaveProperty('mcp_session_id')
			session.sessionId = '0b6f7c1e-4a53-4d0e-9c27-5f1a8e3d9b42'
			expect(options.eventProperties()).toMatchObject({ mcp_session_id: session.sessionId })
		})

		it('keeps a pending event for repeated same-account auth and drops it after a consent revision', async () => {
			const { session, options, prepare } = await install({ surface: 'mcp-remote', perSessionConsent: true })
			session.updateAuth({ userId: 'u1', telemetry: true })
			const pending = prepare()
			session.updateAuth({ userId: 'u1', telemetry: true })
			expect(options.beforeSend({ ...pending, properties: { ...pending.properties } })?.distinct_id).toBe(
				'u1',
			)
			session.updateAuth({ userId: 'u1', telemetry: false })
			session.updateAuth({ userId: 'u1', telemetry: true })
			expect(options.beforeSend(pending)).toBeNull()
			expect(options.beforeSend(prepare())?.distinct_id).toBe('u1')
		})
	})
})
