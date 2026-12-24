import { openBuildReview } from '@extenshi/contracts'
import type { Page } from 'playwright-core'
import { z } from 'zod'
import { serverSnapshot } from './build-map-agent.js'
import { resolveMapHome, updateMapState } from './build-map-store.js'
import type { PreviewView } from './preview-page.js'

const project = z.object({
	id: z.string().uuid(),
	name: z.string(),
	slug: z.string(),
	catalog: z.object({ id: z.number().int().positive(), name: z.string().nullable() }).optional(),
	landing: z.object({ id: z.string().uuid(), code: z.string() }).nullable(),
	forms: z.array(z.object({ id: z.string().uuid(), name: z.string() })),
})
const request = z.discriminatedUnion('action', [
	z.object({ action: z.literal('projects') }).strict(),
	z.object({ action: z.literal('list') }).strict(),
	z
		.object({ action: z.literal('manage'), id: z.string().uuid(), operation: z.enum(['extend', 'revoke']) })
		.strict(),
	z
		.object({
			action: z.literal('create'),
			projectId: z.string().uuid().optional(),
			formId: z.string().uuid().optional(),
			catalogExtensionId: z.number().int().positive().optional(),
			landingId: z.string().uuid().optional(),
			review: z.literal(true).optional(),
			hours: z.union([z.literal(1), z.literal(24), z.literal(168)]),
			shots: z
				.array(
					z
						.object({
							surface: z.enum(['popup', 'options', 'sidepanel']),
							sample: z.enum(['article', 'product', 'empty']),
							png: z
								.string()
								.max(4194304)
								.regex(/^[A-Za-z0-9+/]+={0,2}$/),
						})
						.strict(),
				)
				.min(1)
				.max(12),
		})
		.strict(),
])
const link = z.object({
	id: z.string().uuid(),
	name: z.string(),
	version: z.string(),
	sha256: z.string().nullable(),
	count: z.number().int(),
	catalogStatus: z.string().nullish(),
	catalogReason: z.string().nullish(),
	landing: z.boolean().optional(),
	feedback: z.boolean().optional(),
	createdAt: z.string().datetime(),
	expiresAt: z.string().datetime(),
})
type Project = z.infer<typeof project>
type Result = {
	projects?: Project[]
	review?: string
	error?: string
	url?: string
	id?: string
	links?: z.infer<typeof link>[]
}

// The author opts into a separate, revocable URL visible in map state and to its agents.
export async function reviewPreview(dir: string, version: string, url: string) {
	const { home } = await resolveMapHome(dir)
	const running = await serverSnapshot(home)
	await updateMapState(home, (current) => {
		if (current.reviews.screenshots?.status === 'waiting') throw new Error('Review pending')
		return openBuildReview(current, running?.snapshot.view, {
			node: 'screenshots',
			agent: 'Extenshi preview',
			at: new Date().toISOString(),
			variants: [{ label: `Sample views · v${version}`, preview: url }],
		})
	})
}

// This client and its credential never enter either browser origin or MCP results.
export function previewSharing(bffUrl: string, apiKey: string, dir = process.cwd()) {
	return async (view: Omit<PreviewView, 'expires'>, raw: unknown): Promise<Result> => {
		const parsed = request.safeParse(raw)
		if (!parsed.success) return { error: 'Choose up to 12 screenshots under 3 MiB in total.' }
		const input = parsed.data
		const body = JSON.stringify(
			input.action === 'create'
				? {
						name: view.name,
						version: view.version,
						sha256: view.sha256,
						hours: input.hours,
						projectId: input.projectId,
						formId: input.formId,
						landingId: input.landingId,
						catalogExtensionId: input.catalogExtensionId,
						review: input.review,
						shots: input.shots,
					}
				: input.action === 'manage'
					? { action: input.operation, id: input.id }
					: {},
		)
		if (Buffer.byteLength(body) > 4194304)
			return { error: 'Choose fewer screenshots. The upload exceeds 4 MiB.' }
		try {
			const response = await fetch(`${bffUrl}/v1/previews/${input.action}`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
				body,
				signal: AbortSignal.timeout(15000),
				redirect: 'error',
			})
			if (response.status === 400 && input.action === 'create' && input.projectId)
				return { error: 'Reload projects. Check the listing verification and any selected page or form.' }
			if (response.status === 401) return { error: 'Check your Extenshi API key and restart MCP.' }
			if (response.status === 409) return { error: 'You have 10 active links. Revoke a link first.' }
			if (response.status === 429) return { error: 'Too many requests. Try again in a minute.' }
			if (!response.ok)
				return {
					error:
						input.action === 'manage'
							? 'Refresh the list. Only active links with up to six days left can be extended.'
							: 'Could not share this preview. Check the build name, version and image sizes.',
				}
			if (input.action === 'projects') return { projects: z.array(project).parse(await response.json()) }
			if (input.action === 'list')
				return {
					links: z
						.array(link)
						.max(10)
						.parse(await response.json()),
				}
			if (input.action === 'create') {
				const { id, token, reviewToken } = z
					.object({
						id: z.string().uuid(),
						reviewToken: z
							.string()
							.regex(/^[A-Za-z0-9_-]{43}$/)
							.optional(),
						token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
					})
					.parse(await response.json())
				let review: string | undefined
				if (input.review) {
					try {
						if (!reviewToken) throw new Error()
						await reviewPreview(dir, view.version, `${bffUrl}/preview#${reviewToken}`)
						review = 'Review opened on Build Map → Store screenshots.'
					} catch {
						review =
							'Link created. Review was not opened. Check the workspace, step prerequisites and pending reviews.'
					}
				}
				return { id, review, url: `${bffUrl}/preview#${token}` }
			}
			return {}
		} catch {
			return { error: 'Could not confirm the result. Refresh active links before retrying.' }
		}
	}
}
export type Sharing = ReturnType<typeof previewSharing>

export async function bindSharing(
	page: Page,
	controller: string,
	view: Omit<PreviewView, 'expires'>,
	share: Sharing,
) {
	await page.exposeBinding('previewShare', ({ frame }, raw: unknown) => {
		if (frame !== page.mainFrame() || frame.url() !== `${controller}/`) return null
		return share(view, raw)
	})
}

// Serialized by Playwright and run only on the controller, after gallery capture.
export function mountSharing(view: Omit<PreviewView, 'expires'> & { enabled: boolean }) {
	const el = (id: string) => document.getElementById(id) as HTMLElement
	;(el('share') as HTMLButtonElement).disabled = false
	const dialog = el('sharing') as HTMLDialogElement
	const files = el('files')
	const url = el('share-url') as HTMLInputElement
	const lifetime = el('duration') as HTMLSelectElement
	const status = el('share-status')
	const send = el('create-link') as HTMLButtonElement
	const active = el('active-links')
	const load = el('load-projects') as HTMLButtonElement
	const projectSelect = el('project') as HTMLSelectElement
	const form = el('feedback') as HTMLSelectElement
	const catalog = el('catalog') as HTMLInputElement
	const landing = el('landing') as HTMLInputElement
	const review = el('review') as HTMLInputElement
	let projects: Project[] = []
	const current = () => projects.find((p) => p.id === projectSelect.value)
	function resetProject() {
		const project = current()
		landing.checked = false
		catalog.checked = false
		el('catalog-choice').hidden = !project?.catalog
		el('catalog-name').textContent = project?.catalog
			? `${project.catalog.name ?? project.name} (#${project.catalog.id})`
			: ''
		el('landing-choice').hidden = !project?.landing
		el('landing-code').textContent = project?.landing?.code ?? ''
		form.replaceChildren(new Option('No feedback form', ''))
		for (const f of project?.forms ?? []) form.add(new Option(f.name, f.id))
		el('feedback-choice').hidden = !project?.forms.length
		update()
	}
	projectSelect.onchange = resetProject
	landing.onchange = update
	catalog.onchange = update
	el('destinations').hidden = !view.enabled
	load.onclick = async (event) => {
		if (!event.isTrusted || busy) return
		lock(true)
		try {
			const result = await share({ action: 'projects' })
			projects = result.projects ?? []
			projectSelect.replaceChildren(new Option('Choose a project', ''))
			for (const p of projects) projectSelect.add(new Option(`${p.name} · ${p.slug}`, p.id))
			projectSelect.hidden = !projects.length
			load.textContent = projects.length ? 'Reload projects' : 'Load projects'
			resetProject()
			status.textContent =
				result.error ??
				(projects.length ? '' : 'No verified catalog listings, published pages or enabled forms found.')
		} finally {
			lock(false)
		}
	}
	const share = (window as unknown as { previewShare: (input: unknown) => Promise<Result> }).previewShare
	let busy = false
	let currentId: string | undefined
	let choices: { check: HTMLInputElement; surface: string; sample: string; src: string; bytes: number }[] = []
	function selected() {
		return choices.filter((item) => item.check.checked)
	}
	function update() {
		const selection = selected()
		const bytes = selection.reduce((total, item) => total + item.bytes, 0)
		el('file-count').textContent =
			bytes > 3 * 1024 * 1024
				? 'Over 3 MiB. Select fewer screenshots.'
				: `${selection.length} selected · ${Math.ceil(bytes / 1024)} KiB`
		send.textContent = landing.checked
			? catalog.checked
				? 'Show publicly and submit for review'
				: 'Upload and show publicly'
			: catalog.checked
				? 'Upload and submit for review'
				: 'Upload and create link'
		send.disabled = busy || !view.enabled || !selection.length || bytes > 3 * 1024 * 1024
	}
	function lock(value: boolean) {
		busy = value
		for (const control of dialog.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>(
			'button,select,input',
		))
			control.disabled = value || control.dataset.limit === 'true'
		update()
	}
	async function list() {
		const result = await share({ action: 'list' })
		active.replaceChildren()
		if (result.error) {
			active.textContent = result.error
			return
		}
		if (currentId && !result.links?.some((item) => item.id === currentId)) hideUrl()
		if (!result.links?.length) active.textContent = 'No active links.'
		for (const item of result.links ?? []) {
			const row = document.createElement('div')
			const info = document.createElement('div')
			const meta = document.createElement('small')
			info.textContent =
				item.name +
				' · v' +
				item.version +
				' · ' +
				item.count +
				(item.count === 1 ? ' screenshot' : ' screenshots')
			meta.textContent =
				'Created ' +
				new Date(item.createdAt).toLocaleString() +
				' · Expires ' +
				new Date(item.expiresAt).toLocaleString() +
				' · ' +
				item.id.slice(0, 8) +
				(item.sha256 ? ` · ZIP ${item.sha256.slice(0, 10)}` : '')
			if (item.landing) meta.textContent += ' · Public landing'
			if (item.feedback) meta.textContent += ' · Feedback'
			if (item.catalogStatus)
				meta.textContent += ` · Catalog ${item.catalogStatus}${item.catalogReason ? ` — ${item.catalogReason}` : ''}`
			info.append(meta)
			row.append(info)
			for (const operation of ['extend', 'revoke']) {
				const b = document.createElement('button')
				b.textContent = operation === 'extend' ? '+24 h' : 'Revoke'
				if (operation === 'extend' && Date.parse(item.expiresAt) > Date.now() + 6 * 86400000) {
					b.dataset.limit = 'true'
					b.title = 'Links can last up to seven days from now.'
				}
				b.onclick = async (event) => {
					if (busy || !event.isTrusted) return
					lock(true)
					try {
						const result = await share({ action: 'manage', operation, id: item.id })
						status.textContent =
							result.error ?? (operation === 'extend' ? 'Extended by 24 hours.' : 'Access revoked.')
						if (operation === 'revoke' && item.id === currentId && !result.error) hideUrl()
						await list()
					} finally {
						lock(false)
					}
				}
				row.append(b)
			}
			active.append(row)
		}
	}
	function hideUrl() {
		currentId = undefined
		url.value = ''
		el('created').hidden = true
	}
	el('share').onclick = (event) => {
		if (busy || !event.isTrusted) return
		files.replaceChildren()
		choices = []
		status.textContent = view.enabled ? '' : 'Set EXTENSHI_API_KEY and restart MCP to share.'
		active.replaceChildren()
		lifetime.value = '24'
		review.checked = false
		projectSelect.value = ''
		resetProject()
		el('share-build').textContent =
			view.name +
			' · v' +
			view.version +
			(view.sha256 ? ` · ZIP SHA-256 ${view.sha256}` : ' · Unpacked build')
		for (const tile of el('shots').querySelectorAll('button')) {
			const label = document.createElement('label')
			const check = document.createElement('input')
			check.type = 'checkbox'
			check.onchange = update
			const img = tile.querySelector('img')?.cloneNode() as HTMLImageElement | undefined
			const { surface, sample } = tile.dataset
			if (!img || !surface || !sample) continue
			const file = `${choices.length + 1}-${surface}-${sample}.png`
			label.append(img, check, file)
			files.append(label)
			const bytes = Math.floor((img.src.split(',')[1].replace(/=+$/, '').length * 3) / 4)
			choices.push({ check, surface, sample, src: img.src, bytes })
		}
		update()
		dialog.showModal()
	}
	el('refresh-links').hidden = !view.enabled
	el('refresh-links').onclick = async (event) => {
		if (busy || !event.isTrusted) return
		lock(true)
		try {
			await list()
		} finally {
			lock(false)
		}
	}
	send.onclick = async (event) => {
		if (!event.isTrusted || busy || send.disabled) return
		const shots = selected().map(({ surface, sample, src }) => ({ surface, sample, png: src.split(',')[1] }))
		lock(true)
		hideUrl()
		status.textContent = 'Creating link…'
		try {
			const landingId = landing.checked ? current()?.landing?.id : undefined
			const catalogExtensionId = catalog.checked ? current()?.catalog?.id : undefined
			const formId = form.value || undefined
			const result = await share({
				action: 'create',
				hours: Number(lifetime.value),
				shots,
				catalogExtensionId,
				projectId: landingId || formId || catalogExtensionId ? current()?.id : undefined,
				landingId,
				formId,
				review: review.checked || undefined,
			})
			if (!result.url) {
				status.textContent = result.error ?? 'Unable to create link.'
				return
			}
			currentId = result.id
			url.value = result.url
			el('created').hidden = false
			status.textContent = [
				'Copy this private link now.',
				landingId ? 'Public preview enabled.' : '',
				catalogExtensionId ? 'Submitted for catalog review.' : '',
				result.review,
			]
				.filter(Boolean)
				.join(' ')
			review.checked = false
			projectSelect.value = ''
			resetProject()
			for (const item of choices) item.check.checked = false
			await list()
		} finally {
			lock(false)
		}
	}
	el('copy-link').onclick = async () => {
		url.select()
		try {
			await navigator.clipboard.writeText(url.value)
			status.textContent = 'Link copied.'
		} catch {
			status.textContent = 'Press Ctrl+C or ⌘C to copy the selected link.'
		}
	}
	dialog.oncancel = (event) => {
		if (busy) event.preventDefault()
	}
	el('close-sharing').onclick = () => dialog.close()
	dialog.onclose = () => {
		files.replaceChildren()
		active.replaceChildren()
		choices = []
		hideUrl()
	}
}
