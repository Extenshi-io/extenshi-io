/**
 * Count actual client starts, once per server process. Pair this event with
 * mcp_tool_called to measure how often a connected client uses a tool.
 *
 * `has_api_key` is a boolean and never the key itself. It answers, at the
 * population level, the question this funnel cannot otherwise settle: of the
 * servers that really start, how many are configured well enough to be useful.
 * Every read/scan tool refuses without a key (see MISSING_KEY_MESSAGE), so a
 * high started-but-keyless share is an onboarding problem, not a demand problem.
 *
 * Privacy is unchanged from ./telemetry.ts: sent only with the user's consent,
 * and one boolean on top of the base properties. No path, no key, no user input.
 */

import { captureEvent } from './telemetry.js'

/** The event name, exported so tests and analyses can't drift from the emitter. */
export const SERVER_STARTED_EVENT = 'mcp_server_started'

/** Sink shape, matching captureEvent — injectable so tests need no PostHog. */
type Capture = (event: string, properties: Record<string, unknown>) => void

/**
 * Everything this event carries beyond the base properties. Declared
 * as a closed type rather than a `Record`, so "the payload is one boolean" is
 * enforced by the compiler instead of asserted in prose: a later edit that tries
 * to smuggle the key itself in here does not type-check.
 *
 * A type alias, not an `interface`, deliberately: an interface gets no implicit
 * index signature, so it is not assignable to the `Record<string, unknown>` the
 * sink takes and this would not compile.
 */
export type ServerStartedProperties = {
	has_api_key: boolean
}

/**
 * The properties carried by SERVER_STARTED_EVENT. Split out from the emitter so
 * the mapping "configured key → has_api_key" is directly testable, and so it is
 * obvious at review time that the key's VALUE never reaches the payload.
 */
export function serverStartedProperties(apiKey: string | null | undefined): ServerStartedProperties {
	return { has_api_key: Boolean(apiKey) }
}

/**
 * Report that this process got far enough to serve the MCP protocol.
 *
 * Fail-soft in the same sense as everything else in this package: telemetry must
 * never be able to stop a server from serving, so any throw from the sink is
 * swallowed. Buffered like every other event — the periodic flush and the
 * SIGTERM/beforeExit handlers in index.ts drain it.
 */
export function reportServerStarted(
	apiKey: string | null | undefined,
	capture: Capture = captureEvent,
): void {
	try {
		capture(SERVER_STARTED_EVENT, serverStartedProperties(apiKey))
	} catch {
		// Never throw into startup.
	}
}
