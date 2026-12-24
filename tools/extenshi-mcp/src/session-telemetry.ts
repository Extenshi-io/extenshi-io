/** Request-auth snapshots can outlive a session's current analytics consent. */
const guards = new WeakMap<object, () => boolean>()

export function bindSessionTelemetryGuard(auth: object, allowed: () => boolean): void {
	guards.set(auth, allowed)
}

export function canCaptureSessionTelemetry(auth: unknown): boolean {
	// Local stdio has no session auth: the saved answer in telemetry.ts decides.
	if (!auth || typeof auth !== 'object') return true
	if ((auth as { telemetry?: unknown }).telemetry === false) return false
	return guards.get(auth)?.() ?? true
}

/**
 * The validated auth of an HTTP request, keyed by the request object itself so
 * an entry is collected with its request and can never be read by another one.
 *
 * A stateless server builds a session per request and hands it the auth through
 * a private constructor argument, so nothing public says whose request a session
 * is serving. The host records it here from its `authenticate` hook, and
 * mcp-analytics.ts reads it back when the transport hands that request over.
 */
const requestAuth = new WeakMap<object, object>()

export function rememberRequestAuth(request: unknown, auth: unknown): void {
	if (request && typeof request === 'object' && auth && typeof auth === 'object')
		requestAuth.set(request, auth)
}

export function authOfRequest(request: unknown): object | undefined {
	return request && typeof request === 'object' ? requestAuth.get(request) : undefined
}

const ISSUED_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A transport session ID fit to report: only the UUID shape the server issues.
 *
 * A server that keeps sessions rejects an ID it did not issue before any handler
 * runs. A stateless one cannot, and FastMCP still passes the caller's
 * `Mcp-Session-Id` header through as the session ID — so without this check a
 * caller could put arbitrary text into analytics.
 */
export function reportableSessionId(sessionId: unknown): string | undefined {
	return typeof sessionId === 'string' && ISSUED_SESSION_ID.test(sessionId) ? sessionId : undefined
}
