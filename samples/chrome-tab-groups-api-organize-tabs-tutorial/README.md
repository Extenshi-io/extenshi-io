# Tab Corral — native tab groups by domain with `chrome.tabGroups`

A four-file popup extension that organizes the browser's own tab strip instead
of building a private list: it buckets open tabs by domain, snaps each bucket
into a **named, color-coded native tab group**, merges every window into the
current one, and saves a snapshot of your groups that can be re-applied after
a restart. No service worker, no build step, no dependencies, no binary assets.

![Chrome tab strip after Tidy all: five named, color-coded tab groups, four collapsed and the active one expanded, with the Tab Corral popup open](./screenshot.webp)

It is the companion sample for the
[blog tutorial on the tabGroups API](https://blog.extenshi.io/posts/chrome-tab-groups-api-organize-tabs-tutorial/),
which explains line by line *why* the code is shaped the way it is.

## The one thing to understand

Grouping happens through `chrome.tabs`, styling through `chrome.tabGroups`.
`tabs.group({ tabIds })` creates the group and resolves with its id;
`tabGroups.update(groupId, { title, color, collapsed })` names and tints it.
There is no `tabGroups.create()`. Group ids are per-session handles, so the
snapshot stores **URLs**, never ids — and stores them without the `#fragment`,
because `tabs.query({ url })` takes match patterns and a pattern carrying a
fragment matches no tab.

## Files

| File | Role |
|---|---|
| `manifest.json` | MV3; `tabGroups`, `tabs` and `storage`; a toolbar popup and nothing else |
| `popup.html` / `popup.css` | Header with live counts, the domain list, four buttons, a status line |
| `popup.js` | Buckets the window's tabs by hostname; **Tidy all** groups every domain with 2+ tabs and collapses all but the one you are reading; **Merge windows** moves whole groups with `tabGroups.move()` and loose tabs with `tabs.move()`; **Save / Restore groups** round-trips `{title, color, urls}` through `storage.local` |

## Run it

1. Load the folder via `chrome://extensions` → **Developer mode** → **Load unpacked**.
2. Open 10–15 tabs across four or five sites and pin one, then click the
   Tab Corral toolbar icon: one row per domain, tab count on the right.
3. Click a domain row — a named, colored chip appears around those tabs.
4. Open a second window with a few tabs and hit **Merge windows**, then
   **Tidy all**. The pinned tab stays out of every group.
5. Hit **Save groups**, ungroup by hand, then **Restore groups**.

Checked in Chrome for Testing 158. Worth knowing before you build on it:
grouping a pinned tab unpins it, a pinned tab moved to another window arrives
unpinned, and collapsing the group that holds the active tab succeeds — the
page stays on screen with no tab in the strip — which is why Tidy all leaves
that one group open.

## Permissions

`tabGroups` ("View and manage your tab groups"), `tabs` ("Read your browsing
history" — needed to read each tab's `url` for the hostname buckets) and
`storage` (no warning). No host permissions. The tutorial covers two cheaper
shapes: scoping with `host_permissions`, or requesting `tabs` at runtime.

Apache-2.0 credit: the build leans on Google's
`functional-samples/tutorial.tabs-manager` and `api-samples/windows`,
reworked. This sample is MIT, like the rest of this repository.
