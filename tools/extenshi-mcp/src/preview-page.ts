import type { samples } from './preview-runtime.js'

export const labels = { popup: 'Popup', options: 'Options', sidepanel: 'Side panel' }
export type Surface = keyof typeof labels
export interface PreviewView {
	name: string
	version: string
	pages: Partial<Record<Surface, string>>
	surface: Surface
	labels: typeof labels
	samples: typeof samples
	sample: keyof typeof samples
	origin: string
	mode: 'emulation' | 'gallery' | 'installed'
	sha256?: string
	expires: number
}

export const previewPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Extension preview · Extenshi</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
/* Match Build Map and Dojo. The hosted viewer and npm client ship independently. */
:root{color-scheme:light;--bg:oklch(0.9711 0.0074 80.72);--panel:oklch(0.99 0.004 80);--ink:oklch(0.3 0.0358 30.2);--muted:oklch(0.49 0.03 35);--line:oklch(0.87 0.014 75);--primary:oklch(0.7234 0.1783 41.15);--on-primary:#281407;--accent:#963909;--soft:oklch(0.93 0.044 50);--danger:#a42e31}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--bg:oklch(0.1377 0.0167 150.77);--panel:oklch(0.19 0.017 150);--ink:oklch(0.9423 0.0097 72.6);--muted:oklch(0.74 0.015 90);--line:oklch(0.34 0.025 150);--primary:oklch(0.6731 0.1624 144.2);--on-primary:oklch(0.12 0.02 150);--accent:oklch(0.78 0.15 145);--soft:oklch(0.3 0.06 145);--danger:#ff9898}}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
*{box-sizing:border-box}body{margin:0;color:var(--ink);background:var(--bg);font:14px/1.5 system-ui,sans-serif}
header,nav,.row,.toolbar,.foot{display:flex;align-items:center;gap:12px}
header{height:68px;padding:0 28px;background:var(--panel);border-bottom:1px solid var(--line)}
.logo{display:grid;place-items:center;width:34px;height:34px;background:var(--primary);border-radius:10px}
h1,h2,p{margin:0}h1{font-size:16px;letter-spacing:-.3px}h2{font-size:15px}
.muted,.foot,small{color:var(--muted);font-size:13px}#name{font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:34vw}
.badge{margin-left:auto;background:var(--soft);color:var(--accent);font-size:12px;border-radius:6px;padding:5px 10px;font-weight:600;white-space:nowrap}
main{display:grid;grid-template-columns:minmax(0,1fr) 315px;min-height:calc(100vh - 68px)}
article{display:flex;flex-direction:column;min-width:0;background:radial-gradient(var(--line) .85px,transparent 1px) 0 0/16px 16px}
nav{margin:22px auto 12px;border:1px solid var(--line);background:var(--panel);border-radius:11px;padding:4px;gap:3px}
button,select{font:inherit;font-weight:550;cursor:pointer;border:none;background:var(--panel);color:var(--ink);padding:8px 16px;border-radius:7px}
button:hover{background:var(--soft)}button[aria-pressed=true]{color:var(--accent);background:var(--soft)}
.stage{display:grid;place-items:center;flex:1;padding:16px 28px;min-height:450px}
.window{width:min(100%,400px);background:var(--panel);box-shadow:0 16px 44px #17130c15,0 2px 6px #17130c0c;border-radius:14px;border:1px solid var(--line);overflow:hidden}
.window[data-page=options]{width:100%}.window[data-page=sidepanel]{width:min(100%,360px)}
.toolbar{padding:13px 15px;border-bottom:1px solid var(--line);background:var(--bg);color:var(--muted);font-size:12px}
.dots{color:var(--muted);letter-spacing:3px}.toolbar span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
iframe{color-scheme:light;background:white;display:block;width:100%;height:clamp(345px,51vh,580px);border:0}
.window:not([data-page=popup]) iframe{height:clamp(380px,61vh,720px)}
.foot{justify-content:center;margin:15px 24px 24px;min-height:24px;text-align:center}
aside{padding:26px 23px;background:var(--panel);border-left:1px solid var(--line)}
aside section{padding:22px 0;border-top:1px solid var(--line);margin-top:22px}
aside label{display:block;color:var(--muted);font-size:12px;font-weight:600;margin:18px 0 6px}
select,#reset{width:100%;border:1px solid var(--line);padding:9px 10px}
#reset{margin-top:24px;color:var(--accent)}
.tab{padding:14px;margin-top:12px;background:var(--bg);border-radius:10px}
#url{font-size:12px;color:var(--muted);overflow-wrap:anywhere}
#selection{margin-top:14px;padding-left:10px;border-left:3px solid var(--primary);color:var(--ink)}
aside p{margin-top:10px;font-size:13px;color:var(--ink)}
#timer{margin-left:auto;font:12px ui-monospace,monospace;color:var(--ink)}
[hidden]{display:none!important}
.modes{display:flex;padding:4px;gap:3px;background:var(--bg);border-radius:10px;margin-left:auto}
.modes button{font-size:13px;background:transparent;padding:7px 12px}
.modes button[aria-pressed=true]{background:var(--panel);box-shadow:0 1px 3px #17130c26;color:var(--accent)}
button:disabled,select:disabled{opacity:.55;cursor:default}
.badge{margin-left:0}#name{max-width:22vw}
#share,#create-link,#save,#launch{background:var(--primary);color:var(--on-primary)}
#share:hover,#create-link:hover,#save:hover,#launch:hover{filter:brightness(1.09)}
#gallery{padding:24px;min-width:0}
#gallery .row{justify-content:space-between;margin-bottom:18px}
#shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:16px}
#shots button{border:1px solid var(--line);box-shadow:0 4px 12px #17130c08;padding:0;overflow:hidden;text-align:left}
#shots button:hover{border-color:var(--primary)}
#shots img{width:100%;height:220px;object-fit:contain;object-position:top;background:white;display:block}
#shots span{display:block;padding:12px;border-top:1px solid var(--line);color:var(--ink);font-size:13px}
dialog{max-width:92vw;max-height:92vh;border:none;border-radius:14px;padding:18px}
dialog::backdrop{background:#060b0999}
dialog img{max-width:82vw;max-height:70vh;display:block;margin:10px auto 16px}
#installed{max-width:520px;margin:auto;padding:28px;background:var(--panel);border-radius:14px;border:1px solid var(--line);box-shadow:0 10px 24px #17130c0a}
#installed h2{font-size:20px}#installed p{color:var(--ink);margin:16px 0}
#hash{display:block;overflow-wrap:anywhere;background:var(--bg);border-radius:8px;padding:12px;margin:6px 0 18px;font-size:13px}
#install-status{margin:12px 0 0;color:var(--accent)}
@media(max-width:900px){header{flex-wrap:wrap;height:auto;padding:12px}.modes{order:5;flex-basis:100%}.badge{margin-left:auto}#name{max-width:32vw}}
@media(max-width:780px){main{grid-template-columns:1fr}aside{border-top:1px solid var(--line)}header{padding:0 12px;gap:8px}header .muted,#version{display:none}.stage{padding:10px}nav button{padding:7px 10px}}
#sharing{width:820px;color:var(--ink);padding:24px}
#sharing h2{font-size:20px}#sharing p{margin:12px 0}
#share-build,#share-status{display:block;overflow-wrap:anywhere;margin:10px 0;color:var(--accent)}
#sharing .row{justify-content:space-between;flex-wrap:wrap}
#sharing select{width:auto}#sharing h3{margin:0;font-size:15px}
#files{display:grid;grid-template-columns:repeat(auto-fit,minmax(205px,1fr));gap:10px;max-height:36vh;overflow:auto}
#files label{padding:10px;border:1px solid var(--line);border-radius:10px;cursor:pointer;font-size:13px}
#files label:has(:checked){background:var(--soft);border-color:var(--primary)}
#files img{height:128px;width:100%;object-fit:contain;display:block;margin:0 auto 10px}
#files input{vertical-align:middle;accent-color:var(--primary);margin-right:8px}
#sharing section{border-top:1px solid var(--line);padding-top:12px;margin-top:14px}
#share-url{min-width:0;flex:1;padding:10px;border:1px solid var(--line);border-radius:8px}
#active-links>div{display:flex;align-items:center;gap:4px;padding-top:8px;overflow-wrap:anywhere}
#active-links>div>div{flex:1}#active-links small{display:block}
#active-links button{white-space:nowrap}#active-links button:last-child{color:var(--danger)}
#refresh-links,#copy-link,#close-sharing{border:1px solid var(--line)}
dialog,input{background:var(--panel);color:var(--ink)}input{accent-color:var(--primary)}
#destinations{background:var(--bg);border-radius:10px;padding:14px 16px;margin:12px 0 16px}
#destinations small{display:block;margin:3px 0 0 23px}
#destinations label{font-weight:550;overflow-wrap:anywhere}
.choices{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px}
#destinations select{max-width:245px}#landing-choice,#catalog-choice{display:block;margin-top:12px}
#load-projects{border:1px solid var(--line);color:var(--accent)}
#sharing{scrollbar-gutter:stable}#sharing h2{letter-spacing:-.4px}
</style></head>
<body><header><span class="logo"><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="var(--on-primary)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4"/></svg></span>
<h1>Extension preview</h1><span class="muted">/</span><span id="name"></span><span id="version" class="muted"></span><div class="modes" role="group" aria-label="Preview mode">
<button data-mode="emulation">Interactive</button><button data-mode="gallery">Gallery <span id="count"></span></button><button data-mode="installed">Run ZIP</button>
</div><span class="badge">Local preview</span></header>
<main><article><nav aria-label="Extension pages"></nav><div class="stage"><div class="window">
<div class="toolbar"><span class="dots">●●●</span><span id="page"></span></div>
</div></div>
<section id="gallery" hidden>
<div class="row"><h2>Saved views</h2><div><button id="clear">Clear gallery</button> <button id="share" disabled>Share views</button></div></div>
<div id="shots"></div></section>
<section id="installed" hidden>
<h2>Run in a clean Chromium profile</h2>
<p id="install-info"></p><small>Verified SHA-256</small><code id="hash"></code>
<button id="launch">Launch in clean profile</button><button id="stop" hidden>Stop and remove profile</button>
<div id="install-status" role="status"></div></section>
<div class="foot"><span role="status" id="status"></span><button id="save">Save view</button></div></article>
<dialog><h2 id="caption"></h2><img id="large" alt="Saved extension view"><div class="row"><button id="dismiss">Close</button><button id="replay">Open sample</button><button id="remove">Delete</button></div></dialog>
<dialog id="sharing" aria-labelledby="share-title">
<div class="row"><h2 id="share-title">Share screenshots</h2><button id="close-sharing">Close</button></div>
<small id="share-build"></small>
<p>Choose which PNGs to upload to Extenshi. Check for private details visible in the images. The build details above and sample labels travel with them. No source files, ZIP or browser profile.</p>
<div id="files"></div>
<p>Anyone with the link can view and save these images until expiry. Revoking access cannot erase saved copies.</p>
<div id="destinations">
<label><input id="review" type="checkbox"> Request a Build Map review</label>
<small>A separate link will be saved in this workspace’s Store screenshots step, visible to map users and agents.</small>
<div class="choices"><button id="load-projects">Load projects</button><select id="project" aria-label="Project" hidden></select>
<label id="feedback-choice" hidden>Feedback <select id="feedback"></select></label></div>
<label id="landing-choice" hidden><input type="checkbox" id="landing"> Show publicly on page.extenshi.io/<span id="landing-code"></span> and its domains. Replaces the previous preview.</label>
<label id="catalog-choice" hidden><input type="checkbox" id="catalog"> Submit for catalog review · <span id="catalog-name"></span>
<small>An administrator will review these screenshots. Approval makes them public on this listing until expiry or removal.</small></label>
</div>
<div class="row"><small id="file-count"></small><label>Expires in <select id="duration"><option value="1">1 hour</option><option value="24">24 hours</option><option value="168">7 days</option></select></label>
<button id="create-link" disabled>Upload and create link</button></div>
<div role="status" id="share-status"></div>
<div id="created" class="row" hidden><input readonly id="share-url" aria-label="Preview link"><button id="copy-link">Copy link</button></div>
<section><div class="row"><h3>Active links in your account</h3><button id="refresh-links">Load links</button></div><div id="active-links"></div></section>
</dialog>
<aside><div class="row"><h2 id="details">Sample data</h2><span id="timer"></span></div>
<div id="sample-controls"><label for="sample">Active tab</label>
<select id="sample"><option value="article">Article</option><option value="product">Product page</option><option value="empty">Empty tab</option></select>
<div class="tab"><strong id="title"></strong><div id="url"></div><p id="selection"></p></div>
<button id="reset">Reset demo</button>
</div><p id="mode-help" hidden></p><section id="real-limits" hidden><h2>What runs?</h2>
<p>Chromium loads the verified archive in a new profile. Its pages open as tabs. Toolbar permissions can differ from a toolbar click.</p>
<p>The real window has no sample data. Gallery only captures the emulated interface.</p></section>
<section id="sim-limits"><h2>What is simulated?</h2>
<p>Tab queries return this sample. Script injection returns the selected text. No test site is loaded.</p>
<p>Storage is temporary. Messages use the default locale. Rule toggles only change demo state.</p>
<p>No background scripts, site access, external links, live payments or browser permission checks.</p>
</section><small>Close the window to end this demo. Only a real package test counts toward the browser matrix.</small></aside></main>
</body></html>`

// Runs only on the controller origin. All manifest strings are plain text.
export async function mountPreview(view: PreviewView) {
	const el = (id: string) => document.getElementById(id) as HTMLElement
	const select = el('sample') as HTMLSelectElement
	// The extension always gets a different origin, even on first navigation.
	const frame = document.createElement('iframe')
	frame.title = 'Extension interface'
	frame.sandbox.add('allow-scripts', 'allow-same-origin')
	frame.referrerPolicy = 'no-referrer'
	const stage = document.querySelector('.window') as HTMLElement
	const nav = document.querySelector('nav') as HTMLElement
	const area = document.querySelector('.stage') as HTMLElement
	const command = (
		window as unknown as {
			previewCommand: (action: string, surface: Surface, sample: string) => Promise<string | null>
		}
	).previewCommand
	const install = el('launch') as HTMLButtonElement
	const stop = el('stop') as HTMLButtonElement
	const save = el('save') as HTMLButtonElement
	const modes = document.querySelectorAll<HTMLButtonElement>('[data-mode]')
	const dialog = document.querySelector('dialog') as HTMLDialogElement
	const shots = el('shots')
	let mode: PreviewView['mode'] = 'emulation'
	let busy = false
	let installed = false
	let current = view.surface
	let reset = 0
	el('name').textContent = view.name
	el('version').textContent = `v${view.version}`
	select.value = view.sample
	function source(surface: Surface) {
		const url = new URL(view.pages[surface] as string, view.origin)
		url.searchParams.set('sample', select.value)
		url.searchParams.set('reset', String(reset))
		return url.href
	}
	function show() {
		const key = select.value as keyof typeof view.samples
		const sample = view.samples[key]
		el('title').textContent = sample.title
		el('url').textContent = sample.url
		el('selection').textContent = sample.selection || 'No text selected'
		for (const button of nav.querySelectorAll('button'))
			button.setAttribute('aria-pressed', String(button.dataset.page === current))
		stage.dataset.page = current
		el('page').textContent = `${view.labels[current]}  /  ${view.name}`
		el('status').textContent = 'Interactive emulation · Sample data only'
		frame.src = source(current)
	}
	for (const surface of Object.keys(view.pages) as Surface[]) {
		const button = document.createElement('button')
		button.textContent = view.labels[surface]
		button.dataset.page = surface
		button.onclick = () => {
			if (busy || installed) return
			current = surface
			if (mode === 'emulation') show()
			else updateInstall()
		}
		nav.append(button)
	}
	window.addEventListener('message', (event) => {
		if (event.origin === view.origin && event.source === frame.contentWindow && event.data === 'link-blocked')
			el('status').textContent = 'Links stay closed in this demo.'
	})
	select.onchange = show
	el('reset').onclick = () => {
		reset++
		select.value = view.sample
		current = view.surface
		show()
	}
	function tick() {
		const left = Math.max(0, Math.ceil((view.expires - Date.now()) / 1000))
		el('timer').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`
	}
	tick()
	setInterval(tick, 1000)
	show()
	stage.append(frame)
	function lock(value: boolean) {
		busy = value
		for (const button of modes) button.disabled = value
		for (const button of nav.querySelectorAll('button')) button.disabled = value || installed
		select.disabled = value
		save.disabled = value
		;(el('reset') as HTMLButtonElement).disabled = value
		install.disabled = value
		stop.disabled = value
	}
	function count() {
		el('count').textContent = shots.childElementCount ? `(${shots.childElementCount})` : ''
	}
	async function capture(surface = current, automatic = false) {
		const sample = select.value
		const image = await command('capture', surface, sample)
		if (!image) return false
		const label = `${view.labels[surface]} · ${select.selectedOptions[0].textContent}`
		const tile = document.createElement('button')
		const img = document.createElement('img')
		img.src = image
		img.alt = ''
		const caption = document.createElement('span')
		caption.textContent = label
		tile.dataset.surface = surface
		tile.dataset.sample = sample
		tile.append(img, caption)
		tile.onclick = () => {
			el('caption').textContent = label
			;(el('large') as HTMLImageElement).src = image
			el('remove').onclick = () => {
				tile.remove()
				count()
				dialog.close()
				if (!shots.childElementCount) void switchMode('emulation')
			}
			el('replay').onclick = () => {
				dialog.close()
				select.value = sample
				current = surface
				show()
				void switchMode('emulation')
			}
			dialog.showModal()
		}
		if (shots.childElementCount >= 12) shots.lastElementChild?.remove()
		if (automatic) shots.append(tile)
		else shots.prepend(tile)
		count()
		return true
	}
	el('dismiss').onclick = () => dialog.close()
	dialog.onclose = () => {
		el('large').removeAttribute('src')
		el('remove').onclick = null
		el('replay').onclick = null
	}
	el('clear').onclick = () => {
		shots.replaceChildren()
		count()
		void switchMode('emulation')
	}
	save.onclick = async () => {
		if (busy) return
		lock(true)
		try {
			el('status').textContent = (await capture()) ? 'Saved locally in Gallery.' : 'Could not save this view.'
		} finally {
			lock(false)
		}
	}
	function updateInstall() {
		for (const button of nav.querySelectorAll('button'))
			button.setAttribute('aria-pressed', String(button.dataset.page === current))
		el('install-info').textContent = view.sha256
			? `Open ${view.labels[current]} as a tab in a separate window. The actual extension and background scripts can access the network and use their permissions. Only run code you trust.`
			: 'The current source is a directory. Package it, then reopen preview_extension with artifactPath pointing to extenshi-packages.json or a ZIP with its sha256.'
		el('hash').textContent = view.sha256 ?? 'No verified ZIP selected'
		install.hidden = !view.sha256 || installed
		stop.hidden = !installed
	}
	function ended() {
		installed = false
		el('install-status').textContent = 'The temporary browser has closed.'
		if (mode === 'installed') updateInstall()
		lock(busy)
	}
	window.addEventListener('preview-ended', ended)
	install.onclick = async (event) => {
		if (!event.isTrusted || busy || installed || mode !== 'installed' || !view.sha256) return
		lock(true)
		el('install-status').textContent = 'Starting Chromium…'
		try {
			const version = await command('launch', current, select.value)
			installed = !!version
			el('install-status').textContent = version
				? `Running in Chromium ${version}`
				: 'Launch failed. Check the build and install Playwright Chromium or select a cached Chrome for Testing version.'
			updateInstall()
		} finally {
			lock(false)
		}
	}
	stop.onclick = async () => {
		if (busy) return
		lock(true)
		try {
			await command('stop', current, select.value)
			ended()
		} finally {
			lock(false)
		}
	}
	async function switchMode(next: PreviewView['mode']) {
		if (busy) return
		lock(true)
		try {
			if (mode === 'installed' && next !== 'installed') {
				await command('stop', current, select.value)
				installed = false
			}
			if (next === 'gallery' && !shots.childElementCount) {
				area.hidden = false
				el('installed').hidden = true
				el('status').textContent = 'Capturing extension pages…'
				// Keep the interactive iframe mounted. Visiting the gallery must not
				// discard an unsaved form, scroll position or other page state.
				await capture(current, true)
				for (const surface of Object.keys(view.pages) as Surface[]) {
					if (surface === current) continue
					const extra = frame.cloneNode(false) as HTMLIFrameElement
					extra.src = source(surface)
					frame.hidden = true
					stage.dataset.page = surface
					stage.append(extra)
					try {
						await capture(surface, true)
					} finally {
						extra.remove()
						frame.hidden = false
						stage.dataset.page = current
					}
				}
				if (!shots.childElementCount) {
					next = 'emulation'
				}
			}
			mode = next
			for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.mode === next))
			nav.hidden = next === 'gallery'
			area.hidden = next !== 'emulation'
			save.hidden = next !== 'emulation'
			el('gallery').hidden = next !== 'gallery'
			el('installed').hidden = next !== 'installed'
			el('sample-controls').hidden = next !== 'emulation'
			el('sim-limits').hidden = next === 'installed'
			el('real-limits').hidden = next !== 'installed'
			el('mode-help').hidden = next === 'emulation'
			el('details').textContent =
				next === 'installed' ? 'Real extension' : next === 'gallery' ? 'Local gallery' : 'Sample data'
			el('mode-help').textContent =
				next === 'gallery'
					? 'Select a screenshot to enlarge it or reopen its sample. Save view captures the current state. Only the 12 most recent images stay in this window.'
					: 'Each launch starts fresh. Switching modes closes the real browser and removes its temporary profile.'
			el('status').textContent =
				next === 'gallery'
					? 'Emulated screenshots · Local to this preview'
					: next === 'installed'
						? 'Real browser · No matrix evidence'
						: 'Interactive emulation · Sample data only'
			if (next === 'installed') {
				updateInstall()
				if (!installed) el('install-status').textContent = ''
			}
			if (next === 'emulation' && stage.dataset.page !== current) show()
			if (next === 'gallery' && shots.childElementCount < Object.keys(view.pages).length)
				el('status').textContent = 'Only saved views are shown. Use Save view to add another page.'
			return next
		} finally {
			lock(false)
		}
	}
	for (const button of modes)
		button.onclick = () => void switchMode(button.dataset.mode as PreviewView['mode'])
	return switchMode(view.mode)
}
