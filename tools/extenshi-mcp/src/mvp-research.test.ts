import { describe, expect, it, vi } from 'vitest'
import { buildMapAgent } from './build-map-tools.js'
import { parseToolPolicy } from './tool-profiles.js'
import { registerTools } from './tools.js'

vi.mock('./telemetry.js', async (original) => ({
	...(await original<typeof import('./telemetry.js')>()),
	captureEvent: vi.fn(),
	captureError: vi.fn(),
}))

const idea = { idea: 'Save tabs', audience: 'Readers' }
const task = {
	job: 'Open a list',
	action: 'Save two tabs, close and reopen',
	expected: 'Both URLs are in the list once',
}
const rows = [
	{
		store: 'FIREFOX',
		storeReviewId: '20',
		rating: 5,
		storeUrl: 'https://addons.mozilla.org/test',
		content: 'Please add dark mode\u200b',
		authorName: 'private',
	},
	{ store: 'EDGE', storeReviewId: '7', rating: 4, content: 'Please add export' },
	{ store: 'CHROME', content: 'hidden complaint', rating: 1 },
	{ store: 'EDGE', contentPolicy: 'rating-only', content: 'hidden complaint', rating: 1 },
	{ store: 'UNKNOWN', content: 'hidden complaint', rating: 1 },
]

function fixture(profiles = 'research,develop', oauth = false) {
	const tools = new Map<
		string,
		{
			parameters: { parse: (args: unknown) => never }
			execute: (params: never, context: unknown) => Promise<string>
		}
	>()
	const server = { addTool: (t: any) => tools.set(t.name, t) }
	const bff = {
		getStats: vi.fn(async () => ({})),
		getSearchFacets: vi.fn(async () => ({ total: 120 })),
		getExtendedFilterFacets: vi.fn(async () => ({})),
		getCategoryTree: vi.fn(async () => []),
		searchExtensions: vi.fn(async () => ({
			total: 120,
			items: [{ id: 2, snapshots: [{ name: 'Save', store: 'EDGE' }], matchedFeatures: [{ name: 'Tabs' }] }],
		})),
		getExtensionById: vi.fn(async () => ({ id: 2, latestName: 'Save', latestUsersNumeric: 5 })),
		getReviews: vi.fn(async () => ({ items: rows, aggregate: { rating: 3, ratingCount: 200 } })),
	}
	const getBff = vi.fn(() => bff as never)
	const map = buildMapAgent()
	const report = vi.spyOn(map, 'reportStep')
	registerTools(server as unknown as Parameters<typeof registerTools>[0], {
		auth: oauth ? 'oauth' : 'api-key',
		capabilities: new Set(['read']),
		cfg: { bffUrl: '', scanUrl: '', docsUrl: '' },
		policy: parseToolPolicy([], profiles),
		getBff,
		buildMap: map,
	})
	async function call(name: string, args: unknown) {
		const tool = tools.get(name)
		if (!tool) throw new Error('Tool unavailable')
		return JSON.parse(await tool.execute(tool.parameters.parse(args), {}))
	}
	return { call, tools, getBff, bff, report }
}

describe('local MVP planning', () => {
	it('joins selected shaped reads and reuses them without another BFF call or a map write', async () => {
		const { call, bff, getBff, report } = fixture()
		const market = await call('market_overview', { query: 'tabs' })
		const search = await call('search_extensions', { query: 'tabs' })
		const detail = await call('get_extension', { extension_id: 2 })
		const reviews = await call('get_reviews', { extension_id: 2, language_id: 3, min_rating: 2 })
		const repeat = await call('get_reviews', { extension_id: 2, sort: 'rating' })
		const sourceIds = [market, search, detail, reviews, repeat, reviews].map((r) => r.research.sourceId)
		const input = { ...idea, sourceIds, tasks: [task] }
		const result = await call('plan_extension_mvp', input)
		expect(result.cost).toEqual({ newReads: 0, reusedReadBudget: 6 })
		expect(result.sources.map((s: { readBudget: number }) => s.readBudget)).toEqual([2, 1, 1, 1, 1])
		expect(result.sources[0].summary.total).toBe(120)
		expect(result.sources[1].summary.examples[0]).toMatchObject({ extensionId: 2, features: ['Tabs'] })
		expect(result.sources[2]).toMatchObject({ extensionId: 2, summary: { users: 5 } })
		expect(result.sources[3].summary).toMatchObject({ languageId: 3, minRating: 2, usableExcerpts: 2 })
		expect(result.sample.uniqueExcerpts).toBe(2)
		expect(result.sample.themes).toHaveLength(2)
		expect(result.sample.themes[0]).toMatchObject({
			label: 'Dark mode',
			count: 1,
			examples: [{ store: 'FIREFOX', storeReviewId: '20', sourceId: reviews.research.sourceId }],
		})
		expect(result.tasks[0]).toMatchObject({ ...task, basis: 'hypothesis' })
		expect(result.proposal.answer).toContain('Use a dark theme')
		expect(result.proposal.answer).not.toContain('Please add')
		expect(result._notice).toContain('DATA')
		expect(JSON.stringify(result)).not.toMatch(/hidden complaint|private|\u200b/)
		expect(await call('plan_extension_mvp', input)).toEqual(result)
		expect(bff.getReviews).toHaveBeenCalledTimes(2)
		expect(getBff).toHaveBeenCalledTimes(5)
		expect(report).not.toHaveBeenCalled()
	})
	it('links a custom check to a selected theme without inventing evidence', async () => {
		const { call } = fixture()
		const reviews = await call('get_reviews', { extension_id: 2 })
		const custom = {
			...task,
			job: 'Export the list',
			action: 'Click export with two saved tabs',
			theme: 'Export',
		}
		const input = { ...idea, sourceIds: [reviews.research.sourceId], tasks: [custom] }
		const plan = await call('plan_extension_mvp', input)
		expect(plan.tasks).toHaveLength(2)
		expect(plan.tasks[0]).toMatchObject({ ...custom, basis: 'hypothesis' })
		await expect(call('plan_extension_mvp', { ...input, sourceIds: [] })).rejects.toThrow(
			/missing from this review sample/,
		)
	})
	it('keeps ratings separate from complaint evidence and exposes no proposal under research alone', async () => {
		const { call, bff } = fixture('research')
		bff.getReviews.mockResolvedValueOnce({ items: [rows[2]], aggregate: { rating: 1, ratingCount: 300 } })
		const reviews = await call('get_reviews', { extension_id: 5 })
		const result = await call('plan_extension_mvp', { ...idea, sourceIds: [reviews.research.sourceId] })
		expect(result.sample).toMatchObject({ uniqueExcerpts: 0, themes: [] })
		expect(result.sources[0].summary.ratingCount).toBe(300)
		expect(result.tasks).toEqual([])
		expect(await call('plan_extension_mvp', { ...idea, tasks: [task] })).not.toHaveProperty('proposal')
	})
	it('rejects unknown, cross-process and evicted IDs without a paid retry', async () => {
		const { call, getBff } = fixture()
		const first = await call('market_overview', {})
		expect(first.research.readBudget).toBe(3)
		const input = { ...idea, sourceIds: [first.research.sourceId] }
		await expect(fixture().call('plan_extension_mvp', input)).rejects.toThrow(/expired/)
		for (let n = 0; n < 32; n++) await call('get_extension', { extension_id: 2 })
		await expect(call('plan_extension_mvp', input)).rejects.toThrow(/expired/)
		expect(getBff).toHaveBeenCalledTimes(33)
	})
	it('accepts a keyless idea and rejects missing test outcomes and excessive inputs', async () => {
		const { call, getBff } = fixture()
		const result = await call('plan_extension_mvp', { ...idea, tasks: [task] })
		expect(result.proposal).toMatchObject({ step: 'idea', answer: expect.stringContaining(task.expected) })
		await expect(
			call('plan_extension_mvp', { ...idea, tasks: [{ ...task, expected: '  ' }] }),
		).rejects.toThrow()
		await expect(call('plan_extension_mvp', { ...idea, tasks: Array(4).fill(task) })).rejects.toThrow()
		expect(getBff).not.toHaveBeenCalled()
	})
	it('isolates OAuth and other local profiles even if a map dependency is supplied', async () => {
		for (const client of [fixture('all', true), fixture('security')]) {
			expect(client.tools.has('plan_extension_mvp')).toBe(false)
			expect(await client.call('get_extension', { extension_id: 2 })).not.toHaveProperty('research')
		}
	})
})
