// Runs in the extension iframe only. No Node bindings or handles to the outer page.
// Pass fixtures as data through Playwright, never interpolate them into JavaScript.
export const samples = {
	article: {
		title: 'A field guide to the night sky',
		url: 'https://reader.example/astronomy',
		selection: 'The best time to see the Milky Way is on a clear, moonless night.',
	},
	product: {
		title: 'Oak desk lamp',
		url: 'https://shop.example/lighting',
		selection: 'Warm white · 8 W · $49.00',
	},
	empty: { title: 'New tab', url: 'https://blank.example/', selection: '' },
}

export type Fixture = {
	manifest: Record<string, unknown>
	messages: Record<string, string>
	samples: typeof samples
	origin: string
}

export function installPreviewRuntime(fixture: Fixture) {
	if (location.origin !== fixture.origin || window === window.top) return
	const args = new URLSearchParams(location.search)
	const sample =
		fixture.samples[args.get('sample') as keyof typeof fixture.samples] ?? fixture.samples.article
	const tab = {
		id: 1,
		windowId: 1,
		active: true,
		currentWindow: true,
		index: 0,
		title: sample.title,
		url: sample.url,
	}
	const generation = args.get('reset')
	if (sessionStorage.getItem('generation') !== generation) {
		sessionStorage.clear()
		localStorage.clear()
		sessionStorage.setItem('generation', generation ?? '')
	}
	const listeners = new Set<(changes: unknown, area: string) => void>()
	type Callback = (value?: unknown) => void
	function reply(value: unknown, callback?: Callback) {
		if (callback) queueMicrotask(() => callback(value))
		else return Promise.resolve(value)
	}
	type Values = Record<string, unknown>
	function storageArea(area: string) {
		const read = (): Values => JSON.parse(sessionStorage.getItem(area) ?? '{}')
		function save(next: Values, callback?: Callback) {
			const old = read()
			sessionStorage.setItem(area, JSON.stringify(next))
			const changes = Object.fromEntries(
				[...new Set([...Object.keys(old), ...Object.keys(next)])]
					.filter((key) => JSON.stringify(old[key]) !== JSON.stringify(next[key]))
					.map((key) => [key, { oldValue: old[key], newValue: next[key] }]),
			)
			if (Object.keys(changes).length) for (const fn of listeners) queueMicrotask(() => fn(changes, area))
			return reply(undefined, callback)
		}
		return {
			get(keys?: string | string[] | Values | null | Callback, cb?: Callback) {
				const data = read()
				if (typeof keys === 'function') return reply(data, keys)
				if (keys == null) return reply(data, cb)
				const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys)
				const values = Object.fromEntries(
					list.filter((key) => Object.hasOwn(data, key)).map((key) => [key, data[key]]),
				)
				return reply(typeof keys === 'object' && !Array.isArray(keys) ? { ...keys, ...values } : values, cb)
			},
			set: (values: Values, cb?: Callback) => save({ ...read(), ...values }, cb),
			remove(keys: string | string[], cb?: Callback) {
				const values = read()
				for (const key of typeof keys === 'string' ? [keys] : keys) delete values[key]
				return save(values, cb)
			},
			clear: (cb?: Callback) => save({}, cb),
		}
	}
	const rules = new Set<string>()
	const api = {
		runtime: {
			id: 'extenshi-preview',
			getManifest: () => structuredClone(fixture.manifest),
			getURL: (file: string) => new URL(file, location.origin).href,
		},
		i18n: {
			getUILanguage: () => String(fixture.manifest.default_locale ?? 'en').replaceAll('_', '-'),
			getMessage: (key: string) => fixture.messages[key.toLowerCase()]?.replaceAll('$$', '$') ?? '',
		},
		storage: {
			local: storageArea('local'),
			sync: storageArea('sync'),
			session: storageArea('session'),
			onChanged: {
				addListener: (fn: Parameters<typeof listeners.add>[0]) => listeners.add(fn),
				removeListener: (fn: Parameters<typeof listeners.add>[0]) => listeners.delete(fn),
			},
		},
		tabs: { query: (_query: unknown, cb?: Callback) => reply([{ ...tab }], cb) },
		// Only the starter's selection query is modeled. Never run supplied code.
		scripting: {
			executeScript: (_request: unknown, cb?: Callback) =>
				reply([{ frameId: 0, result: sample.selection }], cb),
		},
		declarativeNetRequest: {
			getEnabledRulesets: async () => [...rules],
			updateEnabledRulesets: async ({
				enableRulesetIds = [],
				disableRulesetIds = [],
			}: {
				enableRulesetIds?: string[]
				disableRulesetIds?: string[]
			}) => {
				for (const id of enableRulesetIds) rules.add(id)
				for (const id of disableRulesetIds) rules.delete(id)
			},
		},
	}
	Object.assign(window, { browser: api, chrome: Object.assign(Reflect.get(window, 'chrome') ?? {}, api) })
	Object.defineProperty(window, 'LanguageModel', { value: undefined })
	// Never launch a real feedback form or checkout from the demo.
	document.addEventListener(
		'click',
		(event) => {
			if (event.target instanceof Element && event.target.closest('a[href]')) {
				event.preventDefault()
				window.parent.postMessage('link-blocked', 'https://preview.invalid')
			}
		},
		true,
	)
}
