/**
 * Custom HTML homepages and welcome pages (pilot, internal-docs/custom-html-pilot.md).
 *
 * Registered only by the local stdio server: the server accepts nothing but the pilot user's own
 * `ek_` key with custom_html.write / custom_html.publish, and the file comes from the workspace.
 * CLI: `extenshi page html …`, on the same BFF procedures.
 */

import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { type FastMCPSessionAuth, type Tool, type ToolParameters, UserError } from 'fastmcp'
import { z } from 'zod'
import type { Bff } from './bff.js'
import { projectIdParam } from './input-fields.js'
import type { ToolCallContext } from './tools.js'
import { assertInsideWorkspace, WorkspacePathError } from './workspace-path.js'

type AddTool = <P extends ToolParameters>(tool: Tool<FastMCPSessionAuth, P>) => void

export const CUSTOM_HTML_MAX_BYTES = 900_000
const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const version = z.number().int().positive()
const welcomePageId = z.string().uuid().describe('pageId from get_custom_html welcomePages.')

/** One .html file inside the workspace, as the upload payload. */
export async function readWorkspaceHtml(
	filePath: string,
	root = process.cwd(),
): Promise<{ filename: string; base64: string }> {
	let resolved: string
	try {
		resolved = assertInsideWorkspace(filePath, root)
	} catch (err) {
		if (err instanceof WorkspacePathError) throw new UserError(err.message)
		throw err
	}
	// The real path, so a link named page.html cannot send another kind of file.
	if (!/\.html$/i.test(resolved)) throw new UserError('Pass one .html file.')
	const info = await stat(resolved)
	if (!info.isFile() || !info.size || info.size > CUSTOM_HTML_MAX_BYTES)
		throw new UserError(
			`"${filePath}" must be a file of 1 to 900,000 bytes with its images and fonts embedded (it has ${info.size}).`,
		)
	return { filename: path.basename(resolved), base64: (await readFile(resolved)).toString('base64') }
}

export function registerCustomHtmlTools(
	add: AddTool,
	bff: (context: ToolCallContext) => Bff,
	fail: (err: unknown) => never,
): void {
	add({
		name: 'get_custom_html',
		description:
			"Read the custom HTML state of a project's homepage and welcome pages. " +
			'A refusal names the missing condition. Returns homepage {hosts (allowed addresses, empty when ' +
			'none is set up), active {version, host, checkedAt} or null, history [{version, hash, bytes, ' +
			'createdAt}] newest first} and welcomePages [{pageId, name, enabled, url, active (SHA-256 or null), ' +
			'draft {hash, createdAt} or null}]. active null means the page builder version is public. Requires a ' +
			'developer key with custom_html.write or custom_html.publish. CLI: extenshi page html status.',
		parameters: z.object({ projectId: projectIdParam }),
		annotations: {
			title: 'Read custom HTML state',
			readOnlyHint: true,
			idempotentHint: true,
			destructiveHint: false,
			openWorldHint: true,
		},
		execute: async (args, context) => {
			try {
				return JSON.stringify(await bff(context).getCustomHtml(args))
			} catch (err) {
				return fail(err)
			}
		},
	})
	add({
		name: 'upload_custom_html',
		description:
			'Check one self-contained HTML file from the workspace and save it as a draft of the homepage, or of ' +
			'a welcome page with welcomePageId. Changes nothing public. The file is UTF-8, up to 900,000 bytes, ' +
			'with images, WOFF2 fonts and scripts embedded; a refusal names the line and column. Homepage returns ' +
			'{version, hash, bytes, hosts, active}; a welcome page returns {hash, bytes, active}. Show the ' +
			'owner the file and these values, then publish_custom_homepage or publish_custom_welcome_page within ' +
			'30 minutes. Requires custom_html.write. CLI: extenshi page html upload.',
		parameters: z.object({
			projectId: projectIdParam,
			filePath: z.string().min(1).max(4096).describe('One .html file inside the workspace.'),
			welcomePageId: welcomePageId.optional(),
		}),
		annotations: {
			title: 'Upload a custom HTML draft',
			readOnlyHint: false,
			idempotentHint: false,
			destructiveHint: false,
			openWorldHint: true,
		},
		execute: async ({ projectId, filePath, welcomePageId: pageId }, context) => {
			const file = await readWorkspaceHtml(filePath)
			try {
				const client = bff(context)
				if (pageId) return JSON.stringify(await client.uploadCustomWelcome({ projectId, pageId, ...file }))
				const state = (await client.getCustomHtml({ projectId })) as {
					homepage: { history: { version: number }[] }
				}
				const expected = state.homepage.history[0]?.version ?? 0
				return JSON.stringify(await client.uploadCustomHomepage({ projectId, expected, ...file }))
			} catch (err) {
				return fail(err)
			}
		},
	})
	add({
		name: 'publish_custom_homepage',
		description:
			"Replace the project's public homepage with an uploaded draft. Ask the owner first: there is no " +
			'private preview on this path. Names the exact draft (version, hash), the address (host from hosts) and ' +
			'what is published now (expectedActiveVersion, 0 for none); any mismatch, or a draft older than 30 ' +
			'minutes, is refused and nothing changes. The page goes live only when its public HTTPS address serves ' +
			'exactly this file. Returns {status, url, checkedAt, detail}: only status verified means published, ' +
			'otherwise the previous homepage stays. Requires custom_html.publish. CLI: extenshi page html publish.',
		parameters: z.object({
			projectId: projectIdParam,
			version: version.describe('Draft version from upload_custom_html.'),
			hash: sha256.describe('hash of that draft.'),
			host: z.string().min(1).max(253).describe('One of hosts, without https://.'),
			expectedActiveVersion: version
				.or(z.literal(0))
				.describe('active.version now, or 0 when active is null.'),
		}),
		annotations: {
			title: 'Publish a custom HTML homepage',
			readOnlyHint: false,
			idempotentHint: false,
			destructiveHint: true,
			openWorldHint: true,
		},
		execute: async ({ expectedActiveVersion: expected, ...args }, context) => {
			try {
				return JSON.stringify(await bff(context).publishCustomHomepage({ ...args, expected }))
			} catch (err) {
				return fail(err)
			}
		},
	})
	add({
		name: 'publish_custom_welcome_page',
		description:
			'Replace a public welcome page with its uploaded draft. Ask the owner first: there is no private ' +
			'preview on this path. Names the draft hash and what is published now (expectedActiveHash, null for ' +
			'the page builder); a mismatch or a draft older than 30 minutes is refused. It applies to an ' +
			'enabled welcome page. The address and install counts stay. Returns {active}. Requires custom_html.publish. CLI: ' +
			'extenshi page html publish --welcome.',
		parameters: z.object({
			projectId: projectIdParam,
			welcomePageId,
			hash: sha256.describe('hash from upload_custom_html.'),
			expectedActiveHash: sha256.nullable().describe('active now, or null.'),
		}),
		annotations: {
			title: 'Publish a custom HTML welcome page',
			readOnlyHint: false,
			idempotentHint: false,
			destructiveHint: true,
			openWorldHint: true,
		},
		execute: async ({ projectId, welcomePageId: pageId, hash, expectedActiveHash: expected }, context) => {
			try {
				return JSON.stringify(await bff(context).publishCustomWelcome({ projectId, pageId, hash, expected }))
			} catch (err) {
				return fail(err)
			}
		},
	})
	add({
		name: 'restore_page_builder',
		description:
			'Take custom HTML offline and show the page builder version again. Homepage: pass ' +
			'expectedActiveVersion; uploaded versions are kept, and without a published builder page the address ' +
			'stops serving a homepage. Welcome page: pass welcomePageId and expectedActiveHash; its uploaded HTML ' +
			'is deleted, so keep the source file. Refused when something else is published now. Requires ' +
			'custom_html.publish. CLI: extenshi page html builder.',
		parameters: z.object({
			projectId: projectIdParam,
			welcomePageId: welcomePageId.optional(),
			expectedActiveVersion: version.optional().describe('Homepage: active.version from get_custom_html.'),
			expectedActiveHash: sha256.optional().describe('Welcome page: active from get_custom_html.'),
		}),
		annotations: {
			title: 'Return to the page builder',
			readOnlyHint: false,
			idempotentHint: false,
			destructiveHint: true,
			openWorldHint: true,
		},
		execute: async (args, context) => {
			const { projectId, welcomePageId: pageId, expectedActiveVersion, expectedActiveHash } = args
			if (
				pageId ? !expectedActiveHash || expectedActiveVersion : !expectedActiveVersion || expectedActiveHash
			)
				throw new UserError(
					'Pass expectedActiveVersion for the homepage, or welcomePageId with expectedActiveHash for a welcome page.',
				)
			try {
				const client = bff(context)
				return JSON.stringify(
					pageId
						? await client.restoreWelcomeBuilder({
								projectId,
								pageId,
								expected: expectedActiveHash as string,
							})
						: await client.restoreHomepageBuilder({ projectId, expected: expectedActiveVersion as number }),
				)
			} catch (err) {
				return fail(err)
			}
		},
	})
}
