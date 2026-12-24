import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readMapState } from './build-map-store.js'
import { labels } from './preview-page.js'
import { samples } from './preview-runtime.js'
import { previewSharing, reviewPreview } from './preview-sharing.js'

it('rejects arbitrary fields locally and never forwards the key across redirects', async () => {
	const view = {
		name: 'Demo',
		version: '1.0',
		origin: 'https://extension.invalid',
		mode: 'gallery',
		sample: 'article',
		surface: 'popup',
		samples,
		labels,
		pages: { popup: 'popup.html' },
	} as const
	const server = createServer((req, res) => {
		seen.push(req.url)
		res.writeHead(307, { Location: '/other' })
		res.end()
	})
	const seen: (string | undefined)[] = []
	server.listen(0, '127.0.0.1')
	await once(server, 'listening')
	try {
		const share = previewSharing(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'ek_test')
		const shot = { surface: 'popup', sample: 'article', png: 'AAAA' }
		for (const extra of [
			{ manifest: {} },
			{ hours: 23 },
			{ shots: [{ ...shot, html: 'bad' }] },
			{ shots: Array(13).fill(shot) },
		]) {
			expect((await share(view, { action: 'create', hours: 1, shots: [shot], ...extra })).error).toBeTruthy()
		}
		expect(seen).toEqual([])
		expect((await share(view, { action: 'list' })).error).toBeTruthy()
		expect(seen).toEqual(['/v1/previews/list'])
	} finally {
		server.close()
	}
})

it('opens a versioned review without replacing an outstanding decision', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'preview-map-'))
	try {
		const url = `https://bff.extenshi.io/preview#${'x'.repeat(43)}`
		await reviewPreview(dir, '1.2.3', url)
		await expect(reviewPreview(dir, '2.0', 'https://example.com/other')).rejects.toThrow('Review pending')
		const { state } = await readMapState(dir)
		expect(state.reviews.screenshots).toMatchObject({
			status: 'waiting',
			round: 1,
			variants: [{ label: 'Sample views · v1.2.3', preview: url }],
		})
		expect(state.nodes.matrix).toBeUndefined()
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
})

it('saves only the dedicated review URL when the author requests a review', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'preview-share-'))
	const token = 'a'.repeat(43),
		reviewToken = 'b'.repeat(43)
	const origin = 'https://bff.extenshi.io'
	const share = previewSharing(origin, 'ek_test', dir)
	const send = vi
		.fn()
		.mockResolvedValue(Response.json({ id: '713dcfbc-d9bc-4fdb-ab94-677f9c88d8ec', token, reviewToken }))
	vi.stubGlobal('fetch', send)
	try {
		const result = await share(
			{
				name: 'Demo',
				version: '1.2.3',
				origin: 'https://extension.invalid',
				mode: 'gallery',
				sample: 'article',
				surface: 'popup',
				samples,
				labels,
				pages: { popup: 'popup.html' },
			},
			{
				action: 'create',
				hours: 1,
				review: true,
				shots: [{ surface: 'popup', sample: 'article', png: 'AAAA' }],
			},
		)
		expect(JSON.parse(send.mock.calls[0][1].body).review).toBe(true)
		expect(result.url).toBe(`${origin}/preview#${token}`)
		expect(result.review).toContain('Review opened')
		expect(JSON.stringify(result)).not.toContain(reviewToken)
		const { state } = await readMapState(dir)
		expect(JSON.stringify(state)).not.toContain(token)
		expect(state.reviews.screenshots.variants[0].preview).toBe(`${origin}/preview#${reviewToken}`)
	} finally {
		vi.unstubAllGlobals()
		await rm(dir, { recursive: true, force: true })
	}
})
