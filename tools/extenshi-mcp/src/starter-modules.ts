import { UserError } from 'fastmcp'
import { moduleDescriptions, type StarterModule } from './template-catalog.js'

// Only fixed starter copy enters generated scripts. Existing project translations
// are consumed at runtime through i18n, never interpolated into JS or markup.
export function starterCopy(localized: boolean) {
	const messages = new Map<string, string>()
	function register(id: string, text: string) {
		const key = `extenshiStarter${id}`
		messages.set(key, text)
		return key
	}
	return {
		prelude: localized ? "import { message } from './messages.js'\n" : '',
		expr: (id: string, text: string) =>
			localized ? `message("${register(id, text)}")` : JSON.stringify(text),
		attr: (id: string, text: string) => (localized ? ` data-i18n="${register(id, text)}"` : ''),
		merge(source: string) {
			let catalog: unknown
			try {
				catalog = JSON.parse(source)
			} catch {
				throw new UserError('Cannot read the default locale catalog.')
			}
			if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog))
				throw new UserError('Expected a default locale message catalog.')
			const taken = new Set(Object.keys(catalog).map((k) => k.toLowerCase()))
			for (const [key, message] of messages) {
				if (taken.has(key.toLowerCase()))
					throw new UserError(
						`A starter message conflicts with ${key}. The original translations are unchanged.`,
					)
				Object.assign(catalog, { [key]: { message } })
			}
			return `${JSON.stringify(catalog, null, '\t')}\n`
		},
	}
}
export type StarterCopy = ReturnType<typeof starterCopy>

export const messageSource = `export function message(key) {
 return (globalThis.browser ?? chrome).i18n.getMessage(key)
}
`

export function moduleInfo(modules: StarterModule[], config: string) {
	// Only report the presence of the configured URL. Never return project values.
	const url = /"FEEDBACK_FORM_URL"\s*:\s*"(https:\/\/[^"]+)"/i.exec(config)?.[1]
	const parsed = url && URL.canParse(url) ? new URL(url) : null
	const ready = parsed && !parsed.username && !parsed.password
	return modules.map((id) => ({
		id,
		description: moduleDescriptions[id],
		...(id === 'feedback'
			? {
					configured: Boolean(ready),
					...(!ready ? { next: 'Create or select a hosted form in Dojo and fetch a fresh scaffold.' } : {}),
				}
			: {}),
		...(id === 'subscription' ? { mode: 'mock' } : {}),
	}))
}

export function modulePanel(modules: StarterModule[], copy: StarterCopy, mode: 'sdk' | 'standalone' = 'sdk') {
	const html: string[] = []
	const scripts: string[] = []
	if (modules.includes('feedback')) {
		html.push(
			`<p><a id="feedback" aria-disabled="true" target="_blank" rel="noopener noreferrer"${copy.attr('NoFeedback', 'Feedback form unavailable')}>Feedback form unavailable</a></p>`,
		)
		scripts.push(`const feedback = document.getElementById('feedback')
const address = globalThis.EXTENSHI_CONFIG?.FEEDBACK_FORM_URL
if (typeof address === 'string') {
 try {
  const url = new URL(address)
  if (url.protocol === 'https:' && !url.username && !url.password) {
   feedback.href = url.href
   feedback.removeAttribute('aria-disabled')
   feedback.textContent = ${copy.expr('Feedback', 'Send feedback')}
  }
 } catch {
  // Keep the link disabled for a missing or invalid form.
 }
}`)
	}
	if (modules.includes('sync')) {
		html.push(`<label><input id="compact" type="checkbox" disabled> <span${copy.attr('Compact', 'Sync compact layout')}>Sync compact layout</span></label>
<output id="sync-status"></output>`)
		scripts.push(`const api = globalThis.browser ?? chrome
const compact = document.getElementById('compact')
const syncStatus = document.getElementById('sync-status')
const key = 'extenshi.starter.compact'
let current = false
function apply(value) {
 current = value === true
 compact.checked = current
 document.body.classList.toggle('compact', current)
}
async function loadPreference() {
 try {
  apply((await api.storage.sync.get(key))[key])
  api.storage.onChanged.addListener((changes, area) => {
   if (area === 'sync' && changes[key]) apply(changes[key].newValue)
  })
  compact.disabled = false
 } catch {
  syncStatus.textContent = ${copy.expr('NoSync', 'Browser sync is unavailable.')}
 }
}
compact.addEventListener('change', async () => {
 compact.disabled = true
 const next = compact.checked
 try {
  await api.storage.sync.set({ [key]: next })
  apply(next)
  syncStatus.textContent = ${copy.expr('Saved', 'Preference saved in browser sync storage.')}
 } catch {
  apply(current)
  syncStatus.textContent = ${copy.expr('SaveFailed', 'Could not save this preference.')}
 } finally {
  compact.disabled = false
 }
})
void loadPreference()`)
	}
	if (modules.includes('subscription')) {
		html.push(`<p${copy.attr('Mock', 'Subscription test only. No charges.')}>Subscription test only. No charges.</p>
<button type="button" id="subscription"${copy.attr('Toggle', 'Toggle test subscription')}>Toggle test subscription</button>
<output id="access"${copy.attr('Free', 'Test access is free.')}>Test access is free.</output>`)
		// Existing unbundled projects have no guaranteed SDK or build step.
		if (mode === 'standalone')
			scripts.push(`// In-memory UI demo only. Never grants real access.
const toggle = document.getElementById('subscription')
const access = document.getElementById('access')
let active = false
toggle.addEventListener('click', () => {
 active = !active
 access.textContent = active ? ${copy.expr('Paid', 'Test subscription active.')} : ${copy.expr('Free', 'Test access is free.')}
})`)
		else
			scripts.push(`import { ExtenshiPayLite } from '@extenshi/pay/lite'

// Isolate every mock license from real install identity and cached purchases.
const toggle = document.getElementById('subscription')
const access = document.getElementById('access')
let paid = false
toggle.addEventListener('click', async () => {
 toggle.disabled = true
 const values = new Map()
 const storage = {
  async get(key) { return values.get(key) },
  async set(key, value) { values.set(key, value) },
  async remove(key) { values.delete(key) },
 }
 let pay
 try {
  pay = new ExtenshiPayLite({
   publishableKey: 'pk_ext_' + '0'.repeat(32),
   mock: true,
   syncTrialStart: false,
   mockData: {
    checkoutEnabled: false,
    entitlements: paid ? [] : [{
     sku: 'demo-monthly', kind: 'subscription', status: 'active', features: ['demo'],
     expiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
    }],
   },
  }, { storage, recoveryStorage: storage })
  paid = await pay.isPaid('demo-monthly')
  access.textContent = paid ? ${copy.expr('Paid', 'Test subscription active.')} : ${copy.expr('Free', 'Test access is free.')}
 } catch {
  access.textContent = ${copy.expr('PayFailed', 'The test subscription is unavailable.')}
 } finally {
  pay?.destroy()
  toggle.disabled = false
 }
})`)
	}
	return { html: html.join('\n'), script: scripts.length ? `${copy.prelude}${scripts.join('\n\n')}\n` : '' }
}
