import { createHash, randomUUID } from 'node:crypto'
import { clusterReviewCorpus, type ReviewIntelligenceInput } from '@extenshi/contracts'
import { UserError } from 'fastmcp'
import { z } from 'zod'
import { renderCatalogPayload } from './untrusted.js'

const task = z.object({
	theme: z
		.string()
		.trim()
		.min(1)
		.max(80)
		.optional()
		.describe(
			'Optional exact sample.themes label from an earlier plan using these sources. Replaces its suggested test.',
		),
	job: z.string().trim().min(1).max(160).describe('What the user wants to accomplish.'),
	action: z.string().trim().min(1).max(180).describe('Reproducible starting state and action.'),
	expected: z.string().trim().min(1).max(180).describe('Observable result that would pass the check.'),
})

export const mvpParameters = z.object({
	idea: z.string().trim().min(1).max(300).describe('Problem the extension would solve.'),
	audience: z.string().trim().min(1).max(160).describe('Who has this problem.'),
	sourceIds: z
		.array(z.string().uuid())
		.max(12)
		.default([])
		.describe(
			'research.sourceId values from earlier catalog results in this local session. Omit for an idea alone.',
		),
	tasks: z
		.array(task)
		.max(3)
		.default([])
		.describe('Up to three proposed user tasks and acceptance checks. These remain hypotheses.'),
})

// These are candidate tests, never assertions about the feature a reviewer meant
// or about what the extension actually does. Keep ambiguous clusters for review.
const suggestions = new Map<string, z.infer<typeof task>>([
	[
		'Dark mode',
		{
			job: 'Use a dark theme',
			action: 'Choose dark mode and reopen the extension',
			expected: 'The dark option is still selected and the background is dark',
		},
	],
	[
		'Keyboard shortcuts',
		{
			job: 'Run the primary action from the keyboard',
			action: 'Press the configured shortcut once on the test page',
			expected: 'The result matches one activation of the primary control',
		},
	],
	[
		'Export',
		{
			job: 'Keep a portable copy of saved items',
			action: 'Save two distinct items and export once',
			expected: 'The exported file contains both items exactly once',
		},
	],
	[
		'Cross-device sync',
		{
			job: 'Reuse settings on a second device',
			action: 'Change a setting on device A and finish sync on device B',
			expected: 'Device B shows the new setting and retains unrelated settings',
		},
	],
	[
		'Crashes and breakage',
		{
			job: 'Repeat the primary workflow reliably',
			action: 'Run the primary action on a fixture, reopen the extension and repeat',
			expected: 'Both runs finish with the same result and no uncaught extension errors',
		},
	],
])

export type CatalogTool = 'market_overview' | 'search_extensions' | 'get_extension' | 'get_reviews'
type Excerpt = ReviewIntelligenceInput & {
	truncated: boolean
	url?: string
	date?: string
	storeReviewId?: string
}
export type SampleRequest = {
	extensionId?: number
	query?: string
	scoped?: boolean
	stores?: string[]
	categories?: string[]
	sort?: string
	minRating?: number
	languageId?: number
	cursor?: number
}
type Source = {
	tool: CatalogTool
	extensionId?: number
	query?: string
	readBudget: number
	sampledAt: string
	summary: Record<string, unknown>
	excerpts: Excerpt[]
}

const text = (value: unknown, max = 160) => (typeof value === 'string' ? value.slice(0, max) : undefined)
const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
const record = (value: unknown): Record<string, unknown> =>
	value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

// Project only already-shaped public fields. Never retain upstream objects,
// auth context, the full request, raw reviews or reviewer identity.
function sample(tool: CatalogTool, payload: unknown, request: SampleRequest): Source {
	const result = record(payload)
	const items = Array.isArray(result.items) ? result.items : []
	const source: Source = {
		tool,
		query: text(request.query),
		extensionId: request.extensionId,
		readBudget: tool === 'market_overview' ? (request.scoped ? 2 : 3) : 1,
		sampledAt: new Date().toISOString(),
		summary: {},
		excerpts: [],
	}
	switch (tool) {
		case 'market_overview': {
			const facets = record(result.facets)
			source.summary = {
				scope: text(result.scope),
				requestedStores: request.stores?.slice(0, 3),
				categories: request.categories?.slice(0, 5).map((c) => text(c, 60)),
				total: number(facets.total),
				stores: Array.isArray(facets.stores)
					? facets.stores
							.slice(0, 3)
							.map((s) => ({ store: text(record(s).name), count: number(record(s).count) }))
					: undefined,
				truncated: !!result.truncated,
			}
			break
		}
		case 'search_extensions':
			source.summary = {
				returned: items.length,
				requestedStores: request.stores?.slice(0, 3),
				sort: request.sort,
				total: number(result.total),
				examples: items.slice(0, 3).map((item) => {
					const row = record(item)
					return {
						extensionId: number(row.id),
						name: text(row.name),
						store: text(row.store),
						features: Array.isArray(row.matchedFeatures)
							? row.matchedFeatures.slice(0, 3).map((f) => text(f, 100))
							: [],
					}
				}),
			}
			break
		case 'get_extension':
			source.summary = {
				name: text(result.name),
				users: number(result.users),
				rating: number(result.rating),
				stores: Array.isArray(result.stores) ? result.stores.slice(0, 3).map((s) => text(s)) : [],
			}
			break
		case 'get_reviews': {
			const aggregate = record(result.aggregate)
			for (const item of items.slice(0, 50)) {
				const row = record(item)
				const store = row.store
				const content = text(row.content, 300)?.trim()
				if ((store !== 'EDGE' && store !== 'FIREFOX') || !content) continue
				const storeReviewId = text(row.storeReviewId)
				const date = text(row.date, 35)
				const url = text(row.storeUrl, 400)
				// Keyset pages and cross-store lookups can overlap. Legacy rows
				// without native IDs are conservatively deduplicated by content.
				const id = createHash('sha256')
					.update(JSON.stringify([store, url, storeReviewId || [date, content]]))
					.digest('hex')
				source.excerpts.push({
					id,
					store,
					url,
					date,
					storeReviewId,
					text: content,
					truncated: row.contentTruncated === true,
					rating: number(row.rating) ?? null,
				})
			}
			source.summary = {
				returned: items.length,
				usableExcerpts: source.excerpts.length,
				sort: request.sort,
				minRating: request.minRating,
				languageId: request.languageId,
				cursor: request.cursor,
				more: result.nextCursor != null,
				rating: number(aggregate.rating),
				ratingCount: number(aggregate.ratingCount),
				reviewsUrl: text(aggregate.storeReviewsUrl, 400),
			}
			break
		}
	}
	return source
}

// One registry per fixed-identity stdio process. There is no global lookup,
// no implicit reuse across projects, no disk cache and no paid fallback.
export function mvpResearch() {
	const sources = new Map<string, Source>()
	function capture(tool: CatalogTool, payload: unknown, request: SampleRequest) {
		const source = sample(tool, payload, request)
		const sourceId = randomUUID()
		if (sources.size >= 32) {
			const oldest = sources.keys().next().value
			if (oldest) sources.delete(oldest)
		}
		sources.set(sourceId, source)
		return renderCatalogPayload({
			...record(payload),
			research: { sourceId, readBudget: source.readBudget, sampledAt: source.sampledAt },
		})
	}

	function plan(input: z.infer<typeof mvpParameters>, mapAvailable: boolean) {
		const reviews = new Map<string, Excerpt & { sourceId: string }>()
		const selected = [...new Set(input.sourceIds)].map((sourceId) => {
			const source = sources.get(sourceId)
			if (!source)
				throw new UserError(
					'Unknown or expired research source. Use IDs from the last 32 catalog results in this process. No reads were retried.',
				)
			const { excerpts, ...context } = source
			for (const row of excerpts) if (!reviews.has(row.id)) reviews.set(row.id, { ...row, sourceId })
			return { sourceId, ...context }
		})
		const report = clusterReviewCorpus([...reviews.values()])
		const themes = report.clusters.map(({ kind, label, count, reviewIds }) => ({
			kind,
			label,
			count,
			examples: reviewIds.slice(0, 2).map((id) => {
				const row = reviews.get(id)
				if (!row) throw new Error('Review classifier returned an unknown reference')
				return {
					sourceId: row.sourceId,
					store: row.store,
					storeReviewId: row.storeReviewId,
					url: row.url,
					date: row.date,
					excerpt: row.text,
					truncated: row.truncated,
				}
			}),
		}))
		const linked = new Set(input.tasks.flatMap((t) => (t.theme ? [t.theme] : [])))
		for (const theme of linked) {
			if (!themes.some((t) => t.label === theme))
				throw new UserError(
					'Task theme is missing from this review sample. Use a returned label or omit the theme to propose a hypothesis.',
				)
		}
		const tasks = [
			...input.tasks.map((t) => ({ ...t, basis: 'hypothesis' })),
			...themes.flatMap((theme) => {
				const suggestion = !linked.has(theme.label) && suggestions.get(theme.label)
				return suggestion ? [{ ...suggestion, basis: 'suggested test', theme: theme.label }] : []
			}),
		]
		const answer = [
			input.idea,
			input.audience,
			...tasks.slice(0, 3).map((t, i) => `${i + 1}. ${t.job} — ${t.action} → ${t.expected}`),
		].join('\n')
		return renderCatalogPayload({
			idea: input.idea,
			audience: input.audience,
			cost: { newReads: 0, reusedReadBudget: selected.reduce((sum, s) => sum + s.readBudget, 0) },
			sources: selected,
			sample: { classifier: report.version, uniqueExcerpts: report.reviewCount, themes },
			tasks,
			limits: [
				'Catalog examples describe supply. Ratings and Chrome aggregates cannot establish individual complaints.',
				'Only selected Firefox and Edge excerpts were classified. Some pages or excerpts may be partial or filtered. English keywords can miss or misclassify themes.',
				'Counts describe this sample only. Validate each proposed test with the author.',
			],
			...(mapAvailable && tasks.length ? { proposal: { step: 'idea', agent: 'MVP research', answer } } : {}),
			next: !tasks.length
				? 'Add tasks with a concrete action and observable expected result.'
				: mapAvailable
					? 'Review the proposal, then pass it to report_build_step in the intended project. Let the author edit and save the idea on the map before creating a project.'
					: 'Use the develop profile with research to propose tasks on the local Build Map. Let the author choose before creating a project.',
		})
	}
	return { capture, plan }
}
