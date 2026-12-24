/**
 * PostHog MCP Analytics (`@posthog/mcp`) — `$mcp_tool_call` etc. for the MCP
 * Analytics product, on top of our own `mcp_tool_*` events (telemetry.ts).
 *
 * FastMCP builds a fresh low-level SDK `Server` per session (stdio: one; HTTP: one
 * per MCP session, or one per request when the server is stateless). We instrument
 * it in `FastMCPSession.connect`, BEFORE the transport delivers anything.
 * FastMCP's own `connect` event is too late: it fires
 * only after FastMCP has polled for client capabilities and listed roots, by which
 * point `initialize`, `tools/list` and early `tools/call`s have already been
 * served uninstrumented. The SDK also wraps `setRequestHandler`, so the tool
 * handlers FastMCP re-registers on `toolsListChanged` stay instrumented.
 *
 * It reuses the telemetry client, so the same gate applies — off unless the
 * user agreed (telemetry.ts), and always off under DO_NOT_TRACK /
 * EXTENSHI_TELEMETRY=0 — and flushTelemetry() drains it.
 *
 * Local stdio: consent is the answer saved in ~/.extenshi/config.json by the
 * CLI. This server cannot prompt, so without that answer nothing is sent.
 *
 * Per-connection consent (hosted connector): the consent screen lets a user
 * decline analytics, recorded as `telemetry: false` on the session's auth (see
 * tools/extenshi-mcp-server/src/identity.ts; tools.ts honours it for our own
 * events). FastMCP keeps a session's auth private, but mcp-proxy hands every
 * validated auth to the public `updateAuth` before it handles a request on an
 * existing session, so we record the choice there. A stateless server has no
 * existing session: each request gets its own, and its auth arrives as a private
 * constructor argument with no updateAuth at all. For that case the host records
 * each request's auth (`rememberRequestAuth`), and we apply it through the same
 * updateAuth as the transport is handed the request (`adoptRequestAuth`). With
 * `perSessionConsent`, events are sent only once a session's auth has said yes —
 * fail closed, so a request whose auth was never recorded is never sent.
 *
 * Configured to keep telemetry.ts's promise — no raw user input, no file paths:
 *   - tool arguments, results and agent intent are dropped (beforeSend);
 *   - error MESSAGES are dropped too: tool errors echo arguments (store ids,
 *     artifact paths), so only `$mcp_is_error` and `$mcp_error_type` remain;
 *   - nothing is injected into tool schemas or results (context, llm_model and
 *     conversation_id parameters are all off), so the tool surface is unchanged;
 *   - `$exception` siblings are off — captureError() already reports those.
 */

import { instrument } from '@posthog/mcp'
import { FastMCPSession } from 'fastmcp'
import { authOfRequest, bindSessionTelemetryGuard, reportableSessionId } from './session-telemetry.js'
import { telemetryAnonymousId, telemetryClient, telemetryEnabled, useSessionConsent } from './telemetry.js'

// The host's half of per-request consent; re-exported so it needs one import.
export { rememberRequestAuth } from './session-telemetry.js'

const DROPPED_PROPERTIES = [
	'$mcp_parameters',
	'$mcp_response',
	'$mcp_intent',
	'$mcp_intent_source',
	'$mcp_error_message',
]

interface Options {
	surface: string
	/** Send a session's events only after its auth has consented (hosted connector). */
	perSessionConsent?: boolean
	/**
	 * The session class of the fastmcp copy the host creates its sessions from.
	 * Defaults to the copy this package resolves; a host that resolves another
	 * physical copy must pass its own, or none of its sessions are instrumented.
	 */
	sessionClass?: { prototype: object }
}

interface SessionActor {
	userId?: string
	allowed: boolean
	revision: number
	/** A connection reused by a different account must reconnect for analytics. */
	ambiguous: boolean
}

// Auth is private in FastMCP; only validated updateAuth calls populate this map.
const actors = new WeakMap<FastMCPSession, SessionActor>()
const AUTH_REVISION = '_extenshi_auth_revision'

let installed = false

/** Call once per process, before `server.start()`. */
export function instrumentMcpAnalytics(opts: Options): void {
	if (installed) return
	installed = true
	// The hosted connector asks each connection itself and has no user machine
	// to keep an answer on, so the saved-on-this-device gate does not apply to
	// it. Declared before any session exists, i.e. before the first event.
	if (opts.perSessionConsent) useSessionConsent()
	const proto = (opts.sessionClass ?? FastMCPSession).prototype as FastMCPSession
	const connect = proto.connect
	proto.connect = function (this: FastMCPSession, ...args: Parameters<typeof connect>) {
		instrumentSession(this, opts)
		if (opts.perSessionConsent) adoptRequestAuth(this, args[0])
		return connect.apply(this, args)
	}
	if (opts.perSessionConsent) {
		const updateAuth = proto.updateAuth
		proto.updateAuth = function (this: FastMCPSession, ...args: Parameters<typeof updateAuth>) {
			const auth = args[0] as { userId?: unknown; telemetry?: unknown } | undefined
			const userId = typeof auth?.userId === 'string' && auth.userId.trim() ? auth.userId : undefined
			const previous = actors.get(this)
			const allowed = userId !== undefined && auth?.telemetry === true
			const ambiguous =
				previous?.ambiguous === true || Boolean(previous?.userId && userId && previous.userId !== userId)
			const changed = previous?.allowed !== allowed || (userId !== undefined && previous?.userId !== userId)
			const snapshot: SessionActor = {
				userId: previous?.userId ?? userId,
				allowed,
				revision: (previous?.revision ?? 0) + Number(changed),
				ambiguous,
			}
			actors.set(this, snapshot)
			// FastMCP reads mutable auth after async validation. Suppress custom
			// telemetry too if this transport switches accounts; permissions and
			// backend identity remain the validated auth's own values.
			if (args[0]) {
				args[0] = { ...args[0], ...(ambiguous ? { telemetry: false } : {}) }
				bindSessionTelemetryGuard(args[0], () => {
					const current = actors.get(this)
					return (
						snapshot.allowed &&
						current?.allowed === true &&
						!current.ambiguous &&
						current.revision === snapshot.revision
					)
				})
			}
			return updateAuth.apply(this, args)
		}
	}
}

/**
 * Gives a session the auth of each HTTP request it is about to handle, before
 * any handler runs. The HTTP transport is handed the raw request, and that
 * request is the key the host recorded its auth under. Transports without a raw
 * request (stdio, in-memory) and requests the host recorded nothing for are left
 * alone; on a server that keeps sessions this repeats what mcp-proxy already did.
 */
function adoptRequestAuth(session: FastMCPSession, transport: unknown): void {
	const target = transport as { handleRequest?: (...args: unknown[]) => unknown } | null | undefined
	const handleRequest = target?.handleRequest
	if (!target || typeof handleRequest !== 'function') return
	target.handleRequest = function (this: unknown, ...args: unknown[]) {
		try {
			const auth = authOfRequest(args[0])
			if (auth) session.updateAuth(auth as Parameters<FastMCPSession['updateAuth']>[0])
		} catch {
			// Analytics must never break a request; without the auth nothing is sent.
		}
		return handleRequest.apply(this, args)
	}
}

function instrumentSession(session: FastMCPSession, opts: Options): void {
	const posthog = telemetryClient()
	if (!posthog) return
	try {
		instrument(session.server, posthog, {
			context: false,
			captureModel: false,
			enableConversationId: false,
			enableExceptionAutocapture: false,
			eventProperties: () => ({
				surface: opts.surface,
				...mcpSessionId(session),
				...(opts.perSessionConsent ? { [AUTH_REVISION]: actors.get(session)?.revision ?? 0 } : {}),
			}),
			beforeSend: (event) => {
				if (!telemetryEnabled()) return null
				const props = event.properties ?? {}
				if (opts.perSessionConsent) {
					const actor = actors.get(session)
					// Snapshot the auth revision before the handler runs. Never attribute
					// an in-flight completion to a later account/consent choice.
					const revision = props[AUTH_REVISION]
					delete props[AUTH_REVISION]
					if (!actor?.allowed || !actor.userId || actor.ambiguous || revision !== actor.revision) return null
					event.distinct_id = actor.userId
					props.$process_person_profile = true
				} else {
					const anonymousId = telemetryAnonymousId()
					if (!anonymousId) return null
					event.distinct_id = anonymousId
					// The install id is never identified or aliased to an account.
					props.$process_person_profile = false
				}
				for (const key of DROPPED_PROPERTIES) delete props[key]
				return event
			},
		})
	} catch {
		// Analytics must never break a session.
	}
}

function mcpSessionId(session: FastMCPSession): { mcp_session_id?: string } {
	const id = reportableSessionId(session.sessionId)
	return id ? { mcp_session_id: id } : {}
}
