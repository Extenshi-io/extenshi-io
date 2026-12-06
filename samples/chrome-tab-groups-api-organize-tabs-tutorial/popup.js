const COLORS = ['blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];

let buckets = new Map(); // domain -> array of Tab objects

function showStatus(message) {
	document.getElementById('status').textContent = message;
}

function domainOf(tab) {
	if (!tab.url) return null;
	try {
		const url = new URL(tab.url);
		if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
		return url.hostname.replace(/^www\./, '');
	} catch {
		return null;
	}
}

async function loadBuckets() {
	const tabs = await chrome.tabs.query({ currentWindow: true });
	buckets = new Map();
	for (const tab of tabs) {
		if (tab.pinned) continue;
		const domain = domainOf(tab);
		if (!domain) continue;
		if (!buckets.has(domain)) buckets.set(domain, []);
		buckets.get(domain).push(tab);
	}
	return tabs.length;
}

function render(totalTabs) {
	const list = document.getElementById('domains');
	list.textContent = '';
	const domains = [...buckets.keys()].sort();
	document.getElementById('empty').hidden = domains.length > 0;
	document.getElementById('stats').textContent = `${totalTabs} tabs · ${domains.length} domains`;
	domains.forEach((domain, i) => {
		const row = document.createElement('li');
		const button = document.createElement('button');
		button.type = 'button';
		button.className = 'domain';
		const count = document.createElement('span');
		count.className = 'count';
		count.textContent = buckets.get(domain).length;
		button.append(document.createTextNode(domain), count);
		button.addEventListener('click', () => groupDomain(domain, i));
		row.append(button);
		list.append(row);
	});
}

async function groupDomain(domain, colorIndex) {
	const tabIds = (buckets.get(domain) || []).map((tab) => tab.id);
	if (!tabIds.length) return;
	try {
		const groupId = await chrome.tabs.group({ tabIds });
		await chrome.tabGroups.update(groupId, {
			title: domain,
			color: COLORS[colorIndex % COLORS.length],
		});
		showStatus(`Grouped ${tabIds.length} ${domain} tabs`);
	} catch (err) {
		showStatus(`Could not group ${domain}: ${err.message}`);
	}
	await refresh();
}

async function tidyAll() {
	const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
	let colorIndex = 0;
	let tidied = 0;
	for (const [domain, tabs] of [...buckets].sort()) {
		if (tabs.length < 2) continue;
		const tabIds = tabs.map((tab) => tab.id);
		try {
			const groupId = await chrome.tabs.group({ tabIds });
			await chrome.tabGroups.update(groupId, {
				title: domain,
				color: COLORS[colorIndex++ % COLORS.length],
				// keep the group you're reading open
				collapsed: !tabIds.includes(activeTab?.id),
			});
			tidied += tabIds.length;
		} catch (err) {
			showStatus(`Skipped ${domain}: ${err.message}`);
		}
	}
	showStatus(tidied ? `Tidied ${tidied} tabs` : 'Nothing to tidy — no domain has 2+ tabs');
	await refresh();
}

async function mergeWindows() {
	const current = await chrome.windows.getCurrent();
	const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
	const others = windows.filter(
		(win) => win.id !== current.id && win.incognito === current.incognito,
	);
	if (!others.length) {
		showStatus('Everything is already in one window');
		return;
	}
	let moved = 0;
	try {
		for (const win of others) {
			const groups = await chrome.tabGroups.query({ windowId: win.id });
			for (const group of groups) {
				await chrome.tabGroups.move(group.id, { windowId: current.id, index: -1 });
			}
			for (const tab of win.tabs || []) {
				if (tab.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) {
					await chrome.tabs.move(tab.id, { windowId: current.id, index: -1 });
				}
				moved++;
			}
		}
		showStatus(`Moved ${moved} tabs from ${others.length} windows`);
	} catch (err) {
		showStatus(`Merge stopped after ${moved} tabs: ${err.message}`);
	}
	await refresh();
}

async function saveSnapshot() {
	const groups = await chrome.tabGroups.query({ windowId: chrome.windows.WINDOW_ID_CURRENT });
	const workspace = [];
	for (const group of groups) {
		if (!group.title) continue;
		const tabs = await chrome.tabs.query({ groupId: group.id });
		const urls = tabs.map((tab) => tab.url?.split('#')[0]).filter(Boolean);
		if (urls.length) workspace.push({ title: group.title, color: group.color, urls });
	}
	if (!workspace.length) {
		showStatus('No named groups to save — tidy first');
		return;
	}
	await chrome.storage.local.set({ workspace });
	const total = workspace.reduce((n, g) => n + g.urls.length, 0);
	showStatus(`Saved ${workspace.length} groups (${total} tabs)`);
}

async function restoreSnapshot() {
	const { workspace } = await chrome.storage.local.get('workspace');
	if (!workspace?.length) {
		showStatus('No snapshot saved yet');
		return;
	}
	let restored = 0;
	for (const saved of workspace) {
		try {
			const tabs = await chrome.tabs.query({ url: saved.urls, currentWindow: true });
			const tabIds = tabs.filter((tab) => !tab.pinned).map((tab) => tab.id);
			if (!tabIds.length) continue;
			const groupId = await chrome.tabs.group({ tabIds });
			await chrome.tabGroups.update(groupId, { title: saved.title, color: saved.color });
			restored++;
		} catch (err) {
			showStatus(`Skipped ${saved.title}: ${err.message}`);
		}
	}
	showStatus(restored ? `Restored ${restored} groups` : 'No open tabs match the snapshot');
	await refresh();
}

async function refresh() {
	render(await loadBuckets());
}

function init() {
	document.getElementById('tidy').addEventListener('click', tidyAll);
	document.getElementById('merge').addEventListener('click', mergeWindows);
	document.getElementById('save').addEventListener('click', saveSnapshot);
	document.getElementById('restore').addEventListener('click', restoreSnapshot);
	refresh().catch((err) => showStatus(err.message));
}

init();
