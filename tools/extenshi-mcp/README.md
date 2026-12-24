# @extenshi/mcp

Use your AI assistant to research competing browser extensions, plan work in
[Build Map](https://docs.extenshi.io/developers/build-map), scan a package and
prepare a release for Chrome, Firefox or Edge.

This [Model Context Protocol](https://modelcontextprotocol.io) server runs locally
over **stdio** with Node.js 20 or newer. It shares the Extenshi CLI's API key.
For a client that connects by URL, see the
[remote connector](https://docs.extenshi.io/developers/mcp#remote-connector).

## Get an API key

An API key is required for catalog and own-project tools. Documentation, templates and static
workflow guides, including `get_development_guide`, work without a key. The backend enforces access
and project entitlements for authenticated operations.

Run `npx @extenshi/cli@latest login` to sign in or create an account. The server
reads the saved key from `~/.extenshi/config.json`. You can also create a separate
[developer key](https://dojo.extenshi.io/api-keys) and supply it through your
client's `EXTENSHI_API_KEY` environment variable.

## Configure your MCP client

This example enables development and security checks. Profiles and `--no-ship`
require `@extenshi/mcp` 0.42.0 or newer. Upgrade older installations first,
as they can ignore these options.

```json
{
  "mcpServers": {
    "extenshi": {
      "command": "npx",
      "args": ["-y", "@extenshi/mcp@>=0.42.0", "--profiles=develop,security", "--no-ship"]
    }
  }
}
```

Restart your client in the extension folder and try this prompt.

> Show my build map. Which steps are ready, and which need a decision from me?

To package the extension and test it in Chromium, follow the
[CLI example](https://docs.extenshi.io/developers/cli#package-and-test-with-an-assistant).

## Choose tools by task

Combine profiles with commas. Shared tools appear once. Omit the profile setting
for the default tool set, or use `--profiles=all` for every profile.

| Task | Profile |
| --- | --- |
| Search the catalog and read reviews | `research` |
| Inspect risks and scan a package | `security` |
| Work on a project and its build map | `develop` |
| Check readiness and submit to stores | `release` |
| Manage pages, translations and feedback | `growth` |
| Manage Pay applications and offers | `monetization` |

Add `--no-ship` to disable `publish_extension`, including credential validation,
and hide the `extension-release` skill on this server. You can still publish a
landing page in `growth` if you have permission. The CLI runs separately.
After restarting, check that `publish_extension` is absent before supplying store credentials.

## Preview a new extension

`list_extension_templates` needs no key. Filter by `browser` (`chrome`, `edge`, `firefox`),
`framework` (`vanilla`, `react-ts`, `vue-ts`) and `task`. The four project types
`popup`, `sidepanel`, `content` and `overlay` still combine. React and Vue need
a popup or side panel to mount their interface.

| Task | Required project type | What the example does |
| --- | --- | --- |
| Basic (`starter`) | Any compatible combination | Checks the packaged manifest and the interface when present |
| Selected text (`text-selection`) | `popup` | Reads selected text on demand with `activeTab` and `scripting` |
| AI assistant (`ai-assistant`) | `sidepanel` | Summarizes pasted text with an available on-device model or shows a prompt to copy |
| Network rules (`declarative-net-request`) | `popup` | Toggles a static `declarativeNetRequest` rule for images under `https://example.com/demo-ad/` |

Both tools accept a `modules` array. Choose any combination. The interactive
modules need a popup or side panel. The preview lists setup details under
`template.modules` and shows any permissions added to the project.

| Module | What the starter includes |
| --- | --- |
| Localization (`localization`) | Adds messages to the default catalog and uses browser i18n. Existing translations stay intact. Review the English starter text, run `extenshi localize prepare . --output ../translation-request`, apply reviewed translations and run `extenshi localize check .`. Rebuild to include the new locales. |
| Feedback (`feedback`) | Opens the configured HTTPS feedback form on click. If the link is disabled, configure the form in Dojo and fetch a fresh scaffold. No form is created automatically. |
| Settings sync (`sync`) | Requests `storage` and saves one compact layout preference in `storage.sync`. Cross-device updates depend on the browser account and sync settings. For Firefox, configure a stable add-on ID. |
| Test subscription (`subscription`) | Bundles `@extenshi/pay/lite` in offline mock mode. Toggle free and paid access in memory. Reloading resets the demo. No live key, checkout or charges. |

Remove the test subscription code and the `extenshi.starter.subscription` marker
in `package.json` before connecting a real offer. Build Map excludes mock
subscriptions from pricing and paywall evidence.

For a new Dojo project with a popup, call `get_project_scaffold` with your project ID.
This read requires identity. It leaves the project and local files unchanged.

```json
{
  "projectId": "your-project-id",
  "browser": "chrome",
  "framework": "react-ts",
  "task": "text-selection",
  "modules": ["localization", "feedback", "sync", "subscription"],
  "preview": true
}
```

Review the template version, file paths and sizes, minimum and added permissions,
site access and sample test. Repeat without `preview` for file contents. Write
the files into a fresh directory per browser, decoding base64 icons. Preserve
`src/extenshi.config.js` exactly as returned. Omitting `framework`, `task`
and `modules` keeps the original Dojo file set.

For an explicit task, framework or module, `template.commands` lists the build and
test steps. For this example, run the following from the new project root
with the Extenshi CLI and a test browser installed. Vanilla JS skips the install unless the test subscription is selected.

```bash
npm install --ignore-scripts
npm run build
extenshi package dist --browser chrome
extenshi test smoke .extenshi/packages/extenshi-packages.json --browser chrome
extenshi test run .extenshi/packages/extenshi-packages.json --browser chrome
```

Review the draft in `extenshi.tests.json` before extending it. It checks startup
and rendering. Test the example's action separately on a suitable page.

## Add modules to an existing extension

Use local MCP 0.71.0+ with `--profiles=develop` or `--profiles=all`. Start in
your workspace and point `dir` at the directory containing the MV3 manifest.
No API key or CLI installation is required. For example, call
`plan_extension_modules` to extend an existing popup.

```json
{
  "dir": "extension",
  "browser": "chrome",
  "modules": ["feedback", "sync", "localization"],
  "target": "popup"
}
```

Review each unified diff, `addedPermissions`, `addedMatches` and warnings.
The preview writes nothing. Resolve any conflicts in your working tree and
preview again. Both `conflict` and `unchanged` omit the plan ID. For a
`ready` plan, approve the changes and call `apply_extension_modules` on
the same connection within 15 minutes.

```json
{ "planId": "<planId from the preview>", "confirm": true }
```

Each plan works once. A changed input or newly occupied path requires a new
preview. Repeating the preview preserves edits to installed modules.

- Choose `chrome`, `edge` or `firefox`. Add missing surfaces with `popup`,
  `options`, `sidepanel`, `background`, `devtools` or `content`. For `content`,
  supply explicit `matches` such as `["https://example.org/*"]`.
- Use `target` to place controls on a static popup, options page or side panel.
  Omit an existing surface from `modules`. Without a target, the first requested
  surface in popup, options, side panel order wins, with options as the fallback.
  A missing surface gets a new page.
- `feedback` reads the HTTPS form URL from `src/extenshi.config.js` when
  present. Without a configured form the link stays disabled. `sync` adds a
  layout preference and requires storage. `subscription` is an in-memory UI
  demo that resets on reload. It installs no SDK and grants no paid access.
- `localization` adds literal manifest names and descriptions and new control
  labels to the default catalog. Review the source messages and translate
  them with `extenshi localize`. Other locales are preserved.

The tools never execute project code. They extend the Extenshi starter's
asset list when recognized. For custom builds, include the new runtime files
in your bundle. Rebuild, package and test the result in your target browser.

## Preview an extension with sample data

On local MCP 0.72.0+ with `--profiles=develop` or `--profiles=all`, call
`preview_extension` to try the UI of a trusted unpacked MV3 build. Use a
desktop with Chrome installed or the Chromium build matching the bundled
Playwright version. Local emulation needs no API key, CLI or extension installation.

```json
{
  "dir": "dist",
  "trusted": true,
  "surface": "popup",
  "sample": "article"
}
```

Only set `trusted` after reviewing the build. Its page JavaScript runs on
your computer. Choose a build directory inside the current workspace.
Every declared UI page must be a local HTML file. The tool opens a temporary
Chromium window and returns `status: "opened"`, the available surfaces and
an expiry time. It keeps page content out of the tool response.

- Switch between the declared `popup`, `options` and `sidepanel` pages.
  Omit `surface` to start with the first available page in that order.
- Pick `article`, `product` or `empty` in **Active tab**. Changing samples
  reloads the panel with new tab and selection data. No real site opens.
- Try the controls. Simulated storage survives page switches. **Reset demo**
  clears that storage and restores the initial page and sample.
- Close the window to discard the profile. One preview can run per connection.
  It closes after 15 minutes or when the MCP server disconnects.

The offline preview intercepts requests in the browser. It supports a subset
of storage, tab queries, runtime metadata, default locale messages and rule
toggles. Script injection returns the sample selection. Background workers,
external links, real network requests and browser permission checks are
unavailable. The tool reads local JS, CSS, images and fonts up to 4 MiB each
and 16 MiB total. HTML, manifest and message files are limited to 512 KiB each.

Local MCP 0.73.0+ adds three views to the same window. Set `mode` to
`emulation` (the default), `gallery` or `installed`.

- **Interactive** runs the page with sample data. **Save view** captures its
  current appearance. The first visit to an empty **Gallery** captures each
  declared page for the selected sample. Open an image to enlarge it, delete
  it or return to its page and sample. Reopening a sample reloads the page.
  The window keeps the latest 12 screenshots. They never enter chat.
- **Run ZIP** requires a trusted Chrome MV3 package and `@extenshi/cli`
  0.84.0+ installed alongside MCP. Use `artifactPath` instead of `dir`.
  After `package_extension`, pass the packages manifest with one Chrome entry.

```json
{
  "artifactPath": ".extenshi/packages/extenshi-packages.json",
  "trusted": true,
  "mode": "gallery"
}
```

For a direct ZIP, also supply `sha256` from the package report. The CLI
checks the digest and manifest references before opening the preview. All
views use those same bytes until you close the window. Reopen after rebuilding.
Archives are limited to 5,000 entries and 64 MiB compressed and expanded.

Select **Run ZIP**, check the digest and choose **Launch in clean profile**
to open the selected page as a tab. Even `mode: "installed"` waits for this
local confirmation. The real extension can run background scripts and use
network access. A matching digest verifies the build identity only.

This second window uses Playwright Chromium or a cached Chrome for Testing
major selected by `chromeVersion` (a string). No browser downloads occur.
Switch views or stop the run to close it and delete the profile. A new
launch starts fresh. Toolbar gestures and native side panel layout can
differ from a tab. Sample data and gallery capture stay in the offline window.

An open preview is never a passing test. For Build Map evidence, package the
build and run `test_extension` on the exact ZIP.

### Share a preview

With local MCP 0.74.0+ and an Extenshi developer API key, open
**Gallery → Share views**. Each link shows a fixed set of screenshots.
The recipient can switch views on a phone or desktop without signing in
or installing the extension. Extension code runs only on your computer.

1. Select the PNGs to share. Check the images for private information.
   Extenshi receives the selected images, their page and sample labels,
   the extension name, version and, for a ZIP, its SHA-256. Source files,
   the archive and the browser profile stay on your computer.
2. Choose **1 hour**, **24 hours** or **7 days**. **Upload and create link**
   sends the selection to Extenshi. There is a 4 MiB limit including
   base64 encoding. Copy the full link now, including the part after `#`.
   Anyone with it can view and save the images. Keep the link private.
3. Choose **Load links** in any preview with the same account to see up to
   ten active links. **+24 h** extends an active link by one day, up to
   seven days from now. **Revoke** stops new requests immediately.
   Open viewers recheck access every 30 seconds. Saved copies remain with
   their recipients. Create a new link to share a different build.

With MCP 0.75.0+, choose any of these options before uploading. All start off.

- **Load projects** lists your published landing pages and enabled feedback
  forms. Select a project and check **Show publicly** to add a preview next to
  the install buttons. **Upload and show publicly** replaces the previous
  public preview. A cached page may take a few minutes to show the change.
- Choose a **Feedback** form to offer it to viewers. Dojo records the version
  from the active preview. Filter responses by **Extension preview**,
  use `list_feedback_responses` with `source: "preview"` and `version`, or run
  `extenshi feedback responses --project <id> --form <id> --source preview --version 1.2.3`
  with CLI 0.85.0+.
- **Request a Build Map review** saves a separate viewing link in the current
  workspace under **Store screenshots**. Map users and agents can open it.
  An existing review awaiting an answer stays in place. Sample views provide
  no browser test evidence.
- With MCP 0.76.0+, select a project linked to a listing you have verified.
  Choose **Submit for catalog review** to send the selected screenshots to
  an independent administrator. Check the listing name and ID before uploading.
  **Load links** shows the decision and any reason for rejection or removal.
  Approval adds **Preview** with the build version to the catalog card and
  listing. A new submission replaces the current preview only after approval.
  The catalog link stops working if the listing is hidden or delisted, the
  project changes hands or your verification expires.

Expiry and **Revoke** close all links to that selection, including links on
cached pages. Store buttons continue to work.

## Prepare a store submission

Start with `prepare_store_submission` on local MCP 0.64.0+ with CLI 0.81.0+
installed alongside it. Use `--profiles=release --no-ship` for preflight
without publishing. The tool is also included in `all`. Supply your
Extenshi API key and a project you own. Full release readiness requires Pro.

Record each target with `set_store_listing` or `extenshi project listing`.
Use the Chrome item ID, Firefox add-on GUID in `itemId`, or Edge Partner
Center `productId`. Record the tested release for each browser with
`extenshi release prepare`. This example checks two builds in the same workspace.

```json
{
  "projectId": "11111111-1111-4111-8111-111111111111",
  "targets": [
    {
      "store": "chrome",
      "artifactPath": ".extenshi/packages/extenshi-packages.json",
      "listingPath": "store/CHROMEWEBSTORE.md",
      "screenshotsDir": "store-screenshots"
    },
    {
      "store": "firefox",
      "artifactPath": "dist/reader.xpi",
      "listingPath": "store/AMO.md",
      "sourcePath": "amo-source.zip",
      "buildInstructionsPath": "BUILD.md"
    }
  ]
}
```

- The tool compares the package SHA-256, version and manifest with the latest
  recorded release for each browser. It checks release evidence per locale.
  Supplied listing files must match the release digest. For screenshots, use the
  directory produced by `extenshi screenshots`. The check reads its index and
  verifies PNGs, hashes, version, store, locale coverage and store limits.
  Omit these paths to rely on recorded evidence alone.
- For Firefox, detected minification requires a separate source archive.
  ZIPs are opened and compressed tar files receive a signature check only.
  Check the build instructions and reproduce the build separately.
- The tool reads project metadata and checks publishing access through Extenshi.
  By default it checks matching local credentials with the store when access is
  confirmed. Set `checkCredentials` to `false` to skip store calls.
  Unverified credentials, unavailable evidence or an inconclusive access check
  leave `readyForReview` false. No files are uploaded or submitted.
- Review each store's `blockers`, `warnings` and `manualSteps`. A successful
  preflight still requires a separate owner decision. Repeat the check after
  changes.

## Approve one local store submission

Starting with local MCP 0.65.0, `publish_extension` requires a Dojo project,
its owner's Extenshi developer key, CLI 0.81.0 or later installed alongside
MCP, and explicit stores. This changes the previous direct submission flow.
`validate_only: true` still checks credentials alone. The standalone CLI and
older installed MCP versions do not enforce this workflow.

1. Record each item ID in the project listing (the product ID for Edge).
   Run `prepare_store_submission` first. The local publisher rechecks package,
   target, access and credentials on each call. Pro projects must pass the
   release checks. On free projects the owner sees that release evidence is
   unavailable. A failed connection never counts as permission.
2. Call `publish_extension` without `approval_ids`. This only requests approval.
   Each store gets a separate ID and Dojo link. For example, to request Chrome
   and Edge for the same ZIP, use the following arguments.

```json
{
  "project_id": "11111111-1111-4111-8111-111111111111",
  "artifact_path": "dist/reader.zip",
  "stores": ["chrome", "edge"]
}
```

3. Open each link in Dojo. Check the project and revision, account fingerprint,
   target, version, package and material hashes, channel and rollout. The account
   fingerprint is the SHA-256 of the Chrome service account email, Firefox JWT
   issuer or Edge client ID. Chrome also shows the publisher ID.
   Set `chrome_publish_type` to `staged` for a manual release, or use `default`.
   Set `chrome_rollout_percent` to 1–100 to request a specific initial percentage.
   When omitted, the store controls distribution. Firefox uses the listed channel.
   Confirm any Firefox creation or preview replacement carefully.
4. Approval expires one hour after the request. Only the owner can grant or
   revoke it in Dojo, up to dispatch. Check `get_approval` with each
   `approvalId`. Approval alone uploads nothing. To submit, repeat the call
   with the approved stores and add an `approval_ids` object mapping each store
   to its ID. To submit only Edge, use `"stores": ["edge"]` and
   `"approval_ids": {"edge": "22222222-2222-4222-8222-222222222222"}`.
   If a submission input changes, request fresh approval.

Extenshi receives identifiers, fingerprints and submission settings. Files,
notes and store credentials stay local until the publisher sends the required
data directly to the selected store. The owner approves metadata reported by
the local client. This control applies to that MCP client only.

Read each store's status separately. A successful, in-flight or uncertain
attempt blocks another dispatch of the same item and version, even with a
different ZIP or project. Never retry a successful store.

## Release a staged Chrome version or increase its rollout

Local MCP 0.67.0+ (`release` or `all`) and CLI 0.82.0+ share this workflow.
Use your developer key and the original Chrome service account. `--no-ship`
hides `manage_store_rollout`. Hosted OAuth has no rollout access.

1. Pass the original Chrome approval ID from `publish_extension` as
   `submissionId`. The submission must have reached `submitted`. Inspect
   the live revisions before choosing a percentage.
2. Use `promote` to release a `STAGED` revision at its configured percentage,
   or `increase` to raise an existing public rollout. Omit `approvalId`
   to request permission for one step. Neither action uploads a ZIP.

```json
{
  "submissionId": "11111111-1111-4111-8111-111111111111",
  "action": "increase",
  "toPercent": 50
}
```

3. Review the project, account, original package, version and percentage in
   Dojo. To stop, decline or revoke the step before dispatch. To proceed,
   approve and repeat the request with the returned step `approvalId`.
   Every further increase requires another decision.
4. After an uncertain response, use `action: "reconcile"` with both IDs
   and omit `toPercent`. A matching live version and percentage confirm
   the step. An unresolved step blocks another write. Avoid concurrent edits
   in the dashboard because the store action targets the current item.

```sh
extenshi rollout "$SUBMISSION_ID" --action inspect
extenshi rollout "$SUBMISSION_ID" --action increase --to-percent 50
extenshi rollout "$SUBMISSION_ID" --action increase --to-percent 50 --approval-id "$STEP_ID"
extenshi rollout "$SUBMISSION_ID" --action reconcile --approval-id "$STEP_ID"
```

[Chrome requires over 10,000 seven-day active users for partial rollout](https://developer.chrome.com/docs/webstore/update).
Use the [Developer Dashboard for visibility changes](https://developer.chrome.com/docs/webstore/using-api),
including a manual trusted-testers trial followed by a separate public release.
If the store does not support a partial rollout, the tool never substitutes 100%.
It stops on ambiguous channels, a warning, a takedown or an unexpected revision.
An increase cannot be reversed here. If necessary, stop increasing exposure
and prepare a corrected version.

### Monitor one automatic increase

In local MCP 0.68.0+ or CLI 0.83.0+, use `auto` for one planned increase of a
live Chrome version. Link the project to the claimed listing, verify the item
in Dojo and connect its PostHog source. The build needs Extenshi Collector
heartbeats and error reporting. Only installations sharing compatibility data
contribute to this sample.

1. Propose the next percentage without an approval ID. The owner reviews the
   automatic step and thresholds in Dojo. A manual approval cannot run it.
2. After approval, repeat `auto` with the returned `approvalId`. Keep that
   local call running. Use the CLI for long waits if your MCP host has a short
   timeout. The server checks health every two minutes. Only the local client
   can send the increase to Chrome, using the original service account.
3. In a separate call use `monitor` for the latest sample or `stop` to withdraw
   permission before dispatch. Both take the two IDs and only require your
   developer key. Closing the watcher leaves the approval active. To restart,
   check the status first. Reconcile a step already in dispatch.

```sh
extenshi rollout "$SUBMISSION_ID" --action auto --to-percent 50
# After approval, keep this running
extenshi rollout "$SUBMISSION_ID" --action auto --to-percent 50 --approval-id "$STEP_ID"
# From another terminal
extenshi rollout "$SUBMISSION_ID" --action monitor --approval-id "$STEP_ID"
extenshi rollout "$SUBMISSION_ID" --action stop --approval-id "$STEP_ID"
```

The observation window starts at approval. The step needs at least 15 minutes,
100 distinct Chrome installations reporting a heartbeat for the exact version,
and a heartbeat in the last five minutes. Checks expire after two minutes.
Missing or invalid data holds the step. Permission expires one hour after the
proposal, even when the sample is too small.

One reported error, three listing reviews of one or two stars, or three
Chrome uninstall survey responses for this version stop the step and create
a `rollout_stage` notification subject to delivery preferences. Catalog reviews
can arrive late and cover the whole listing. Survey responses only count
people who answered. Check Dojo for the stop reason. Investigate before
requesting another step. A stop cannot undo a dispatched increase.


## Check an interrupted submission

Use local MCP 0.66.0+ with the `release` or `all` profile, your Extenshi API
key and the same store account. This also works with `--no-ship`.
Check `get_approval` first. For `dispatching` or `uncertain`, call
`reconcile_store_submission` with the original approval ID for one store.

```json
{ "approvalId": "22222222-2222-4222-8222-222222222222" }
```

The client reads the store and reports the result to Extenshi. It never uploads
a file or retries a submission. You can run it after restarting MCP without the ZIP.

- Chrome checks submitted and published revisions. Firefox checks the current
  AMO version. A match can confirm the version exists. It cannot verify the
  package hash. An older version alone leaves the attempt blocked.
- Edge checks only the operation saved from this attempt. Publisher 0.11.2+
  retains operation IDs on polling errors. A successful publish counts as
  submitted. An upload alone or a missing operation ID leaves the attempt blocked.
- Only a recorded Edge operation that returns `Failed` allows a fresh request.
  Check Partner Center first, then call `publish_extension` for Edge alone
  without `approval_ids`. The owner must approve again in Dojo.

`submitted` means the local publisher reported submission or MCP observed the
version in the store. Check review progress and public availability separately
with `get_store_release_status` and the store dashboard. If the result is
inconclusive, check again later.

## Monitor a public release

Use `monitor_release` with local MCP 0.77.0+, an Extenshi developer key and
`--profiles=release --no-ship` or `all`. In Dojo open **Release checks → Monitor release**.
From a bound project, CLI 0.86.0+ offers `extenshi release monitor --store chrome --version 1.2.3 --days 7`.

```json
{ "projectId": "11111111-1111-4111-8111-111111111111", "store": "chrome", "version": "1.2.3", "days": 7 }
```

Choose `chrome`, `firefox` or `edge`. Omit the version to use the current listing.
The comparison starts at the first public observation, which can lag publication.
An upload or approval cannot start it. Both periods have the same length, up to
the requested 1–30 days on each side. A recent release shortens both periods.

- Compare the last available rating and dated reviews across the whole listing.
  Check the timestamps and other observed versions before interpreting changes.
- Feedback and uninstall responses come from your project and the selected browser.
  Preview feedback is excluded. `versioned` counts records with a version and
  `matched` counts the selected version. Response counts cannot establish uninstall rates.
- Collector counts require a matching claimed listing and an active PostHog connection.
  Permission changes compare unambiguous recorded builds of the two versions.
- A missing source returns `null`. With insufficient history, check the listing and
  try again after the next observation. Reproduce suspected regressions separately.
  The report makes no rollout changes and creates no subscription.

### Check a reported regression

In local MCP 0.78.0+ with CLI 0.87.0+, use `--profiles=develop,release --no-ship`.
Read `monitor_release` first. The report groups new or increasing complaints by
source, page and symptom. Feedback bugs, website problems and uninstall reports
of bugs or slowdowns must match the browser and the version on each side.
Dated one- and two-star reviews cover the listing. English and Russian wording
can identify blank pages and inactive or failing controls. Check the source to
understand a group. A count increase alone cannot establish cause.

Check `complaints.skipped` for unavailable sources or a period with over 500
complaints from one source. Shorten the period when possible. A new group means
zero matches in the earlier sample. This can happen when collection has just begun.

After the owner selects two trusted builds, call `reproduce_release_regression`.
Both builds can access the network. The tool drafts one test and runs it in two
fresh profiles. It never uploads the builds or runs instructions from feedback.

```json
{
  "signalId": "feedback.popup.blank",
  "store": "chrome",
  "previous": "1.2.2",
  "version": "1.2.3",
  "previousArtifactPath": "builds/1.2.2.zip",
  "artifactPath": "builds/1.2.3.zip"
}
```

- Use the exact ID and versions from the report. Blank popup and options checks
  work in Chromium, Edge and Firefox. For manual Firefox drafts, set `inventory=false`.
- Control matching in Chromium and Edge requires the exact operator-approved
  `controlLabel` and `EXTENSHI_MCP_INTERACT=1`. For ambiguous reports, inspect the
  source and pass a single reviewed `scenarioPath` from `generate_regression_tests`.
- `regressed` requires a pass followed by a measured failure of the same check
  on distinct builds in a matching environment. Other outcomes are `pre_existing`,
  `passed_after_failure`, `not_reproduced` and `inconclusive`. Use the returned
  `scenarioPath` with `get_regression_history` to inspect both local reports.

In Dojo → Release monitor, opt into in-app alerts or email separately. Each
selection covers all active projects. The scheduled check compares seven days
around the first observation of each current store release, independently of
the report filters. Each group can alert once per project, store listing, version
and selected channel. Reads never subscribe you or trigger local test runs.

### Read the browser matrix

With MCP 0.83.0+, call `get_browser_matrix` with `projectId` to read results
from [the project's CI](https://docs.extenshi.io/developers/cli#browser-matrix).
It is available in the develop and release profiles. Each browser shows its
own latest completed attempt, time, commit, package hash and tested builds.
Compare run IDs and attempts before treating two results as one run.
Open a cell's report link in Dojo to inspect the exact attempt.

With MCP 0.84.0 and the updated BFF, `recommended` lists the current
audience-based majors and snapshot date per family. Use the actual cells
for historical coverage. `run.audienceAsOf` identifies the snapshot used by
CI and `cells[].advisories` links the build to upcoming Chrome API changes.
Weekly installation counts are visible to the owner in Dojo.

A missing version is a gap. Local checks, smoke evidence alone and an older
workflow without a matrix cannot fill it. GitHub verifies the workflow
identity and conclusion. Scenario outcomes come from the author's CI.
This tool only reads results. Keep credentials in GitHub Actions secrets.

### Propose a repair for a confirmed regression

With local MCP 0.79.0+, CLI 0.88.0+ and a developer key, use
`propose_regression_fix` after a `regressed` result. Ask the owner before
running either build. The extension can access the network. Use
`--profiles=develop,release --no-ship` to include `get_approval`.

1. Choose two trusted unpacked directories that match the project’s GitHub
   repository. The older commit must be an ancestor of the default branch tip.
   For source projects, follow the bundler instructions below.
2. Reuse the signal, store, versions, comparison window and unchanged
   `scenarioPath` from the comparison. Pass `projectId`, both full commit IDs
   (`previousCommit` and `baseCommit`), `previousArtifactPath`, `artifactPath`,
   and the extension’s repository `directory` (omit for root). Use the same
   approved label for a control check.
3. With MCP 0.80.0+ and CLI 0.89.0+, prefer `edits` to preserve other changes.
   Each `find` must occur exactly once in the current file. Choose `replace`
   from the same file in the working version, or use an empty string to delete
   the match. Add surrounding context to disambiguate a match. For example,
   these two edits make a heading visible while keeping its current wording
   and the author's color choice.

   ```json
   {
     "edits": [
       { "path": "popup.html", "find": "<h1 hidden>", "replace": "<h1>" },
       { "path": "view.css", "find": "display: none", "replace": "display: block" }
     ]
   }
   ```

   Use up to 20 non-overlapping edits across five changed HTML, CSS, JS or
   MJS files (64 KiB each, up to 4,096 UTF-16 units per fragment). A missing or
   ambiguous match stops the entire request. To restore one whole file instead,
   use `restorePath` alone. This replaces any unrelated changes in that file.
4. MCP tests the previous release, failing release and one temporary copy with
   all edits together. Only a pass, measured failure and pass in the same
   browser environment can produce a request. The checkout stays untouched.
   Review each diff at `approvalUrl`. For `edits`, the service receives paths, ranges,
   versions and hashes. It reconstructs the edits using GitHub and verifies
   the inputs. Results are local observations without CI attestation.
5. The owner has one hour to approve the entire set in Dojo. Approval creates
   a fresh branch with one commit and opens a draft PR. The GitHub App needs
   contents and pull requests write access. If the branch changes, retest the
   new base. Check `get_approval` for the PR or a branch-only outcome. Run
   project CI before merging. No merge or store upload happens automatically.

#### Propose a patch with new code

With local MCP 0.82.0+ and CLI 0.91.0+, use `patches` when the fix needs
code that does not exist in the working version. Choose one mode per request.
Prefer `edits` when previous code is sufficient.

Review the proposed code before testing it. It runs locally and can access
the network. To opt in, the owner sets `EXTENSHI_MCP_REPAIR_PATCHES=1` when
starting MCP. A project `.env` cannot enable this. Bundled projects also
require separate permission to run the build.

For example, replace the opening tag and add a stylesheet while preserving
the current heading text and the rest of the popup.

```json
{
  "patches": [
    { "path": "popup.html", "find": "<h1 hidden>", "replace": "<link rel='stylesheet' href='heading.css'><h1 class='title'>" },
    { "path": "heading.css", "find": "", "replace": ".title { overflow-wrap: anywhere }" }
  ]
}
```

Each `find` must match exactly once in the original current file. To insert,
repeat the anchor in `replace` along with the new text. An empty `replace`
removes a match. An empty `find` creates a new file at an unused path.
Changes cannot overlap or leave a file empty. The same file and fragment
limits apply, with at most 16 KiB of replacement text in total. Keep changes
to runtime code. Test files, build configuration and generated output are
excluded.

After the three checks pass in the expected order, MCP sends replacement
text along with paths, offsets and verification metadata. Keep credentials
and private data out of replacements, including repeated anchors. The
request is encrypted at rest. Dojo shows each diff against the pinned
GitHub base and marks new files. Review all changes and confirm the exact
candidate before opening the draft PR. If the base moves, test again.

#### Repair a project with a bundler

With local MCP 0.81.0+ and CLI 0.90.0+ on macOS or Linux, compare the
**built** extensions first. Reuse that scenario. For the repair, point
`previousArtifactPath` and `artifactPath` to the two **source** directories
inside the workspace. Both need an npm `build` script and their own installed
dependencies. For example, a Vite project can use these fields in the request.

```json
{
  "previousArtifactPath": "previous",
  "artifactPath": "current",
  "build": { "output": "dist", "versionFile": "public/manifest.json" },
  "edits": [{ "path": "src/popup.ts", "find": "panel.hidden = true", "replace": "panel.hidden = false" }]
}
```

Only run this on trusted projects. Review the scripts, dependencies and edits
first. Scripts run with your user permissions and can access files and the
network. Temporary copies do not provide a sandbox. To authorize this pair,
set `EXTENSHI_TRUSTED_REPAIR_SOURCES=/absolute/previous:/absolute/current`
in the MCP launch environment for this session. A project `.env` cannot
grant permission.

The runner copies each source snapshot and its local `node_modules` to a
fresh directory. It runs `npm --offline --ignore-scripts run build` once per
copy with a two-minute limit. It skips install, prebuild and postbuild.
Use self-contained dependencies without external links. Dotfiles and
scenario sidecars are excluded. Keep source and output under 32 MiB each,
excluding dependencies. The output must be an untracked `dist/` or `build/`
with a root manifest. Its version must match `versionFile` in the source,
one of `manifest.json`, `public/manifest.json`, `src/manifest.json` or
`package.json`.

Use `edits` or `patches` under `src/` only. TS, JSX, TSX and Vue are also
supported. Dojo shows the build settings, three local ZIP hashes and
source diffs. The service verifies the source trees against GitHub.
Rebuild in project CI to verify the local results. Generated output stays
out of the PR.

## Check which version reached each store

Start local MCP 0.63.0+ with `--profiles=release --no-ship` or the `all`
profile and your Extenshi API key. Call `get_store_release_status` with
a project you own. Copy its ID from `list_my_projects`.

```json
{ "projectId": "11111111-1111-4111-8111-111111111111" }
```

For Chrome, Firefox and Edge, compare the following evidence.

- `authorListing` reflects the workspace, including `set_store_listing`.
  `recordedPackage` is the latest workspace release for that browser.
  Workspace times describe the revision containing those values.
- `history` for a connected Chrome item includes the last saved store snapshot,
  both revisions, rollout percentages and up to five recent publish jobs.
  The requested percentage can differ from the actual rollout. An unattributed
  job belongs to the item and may have been started outside this project.
- `publicListing` shows what the catalog last saw. Check `observedAt` and
  `ageSeconds`. A staged version 2 and a public version 1 can both be correct.
  Null or unknown fields mean evidence is missing. A local CLI submission
  may have no corresponding server job.

By default the tool reads saved data only. Add `"localStores": ["chrome", "firefox"]`
to query matching accounts directly with the local publishing environment
variables. Chrome requires the project item ID, Firefox the exact AMO GUID
in `itemId`. For Edge, record the Partner Center `productId` and pass
`"localStores": ["edge"]` with `"edgeOperation": {"kind":"publish","id":"operation-id"}`
(use `"upload"` for upload operations). The separate `local` result shows
the Chrome client's first channel versions, the AMO add-on state or the
specified Edge operation. Store credentials stay on this machine. The tool
does not upload, submit, update listings or change the saved snapshot.

## Plan an MVP from catalog results

With local MCP 0.59.0+, start with `--profiles=research,develop`. Use
`plan_extension_mvp` to draft testable tasks before creating a project.
Planning works offline with an idea and your own tasks. For example, try

```json
{
  "idea": "Save tabs for later reading",
  "audience": "People researching several topics at once",
  "tasks": [{
    "job": "Return to a reading list",
    "action": "Save two tabs, close the browser and reopen the extension",
    "expected": "Both saved URLs appear once in the original order"
  }]
}
```

For market context, check `get_credit_balance` first. Budget two reads for
a filtered `market_overview` or three for a catalog-wide overview, plus one
per `search_extensions`, `get_extension` or `get_reviews` page. In `research`
or `all`, these results include `research.sourceId`, `readBudget` and
`sampledAt`. Pass up to 12 IDs in `sourceIds` to reuse selected results.
The last 32 results are kept in memory in this process only. An expired ID
returns an error. Planning never retries paid calls.

Review Intelligence groups available Firefox and Edge excerpts. Check
the examples before accepting a suggested test. English keywords can miss
issues and the sample may be biased. Chrome ratings provide context only.
To refine a suggested test, repeat the plan with the same sources and set
a task's `theme` to an exact label from `sample.themes`. The task remains
a hypothesis. The first three tasks, starting with your own, form the draft.
The tool never unlocks a paid report or saves a decision. With `develop`
also enabled, review the returned `proposal`, pass it to `report_build_step`
in the correct folder and open `show_build_map` at `idea`. The author can
edit the proposed tasks and save their choice before project creation.

## Local browser tests

With **MCP 0.43.0+** and **CLI 0.63.0+**, start the local server in the extension
project and explicitly select `develop` or `all`. These tools are free and need
no key. The hosted connector cannot read your files or start your browser.

For Chromium or Edge, install Playwright alongside the CLI. This example uses
`npx` to resolve the packages together. It requires the listed versions to be on npm.

```json
{
  "command": "npx",
  "args": [
    "-y", "--package=@extenshi/mcp@>=0.43.0",
    "--package=@extenshi/cli@>=0.63.0", "--package=playwright",
    "extenshi-mcp", "--profiles=develop", "--no-ship"
  ]
}
```

1. Ask `get_test_environment` about `browser: "chromium"`. Install a matching
   browser separately if needed. The tools never download one.
2. Build the extension as usual. Call `package_extension` with
   `{"dir":"dist","browsers":["chrome"]}`. Keep the returned manifest path and SHA-256.
3. Pass the manifest path as `artifactPath` to `test_extension` with
   `browser: "chromium"` and `mode: "smoke"`. Use `mode: "run"` on the same package
   for `extenshi.tests.json`. Check the first differing step and the local report.
   After fixing a failure, rebuild and package again before repeating the test.

Package output goes under `.extenshi/packages/`. Each run writes a report and any
screenshots under `.extenshi/test-results/`. Keep these files private. The chat
receives a summary. Unsupported checks stay visible.

With MCP 0.56.0+ and CLI 0.76.0+, `test_extension` supports Firefox smoke
`sites` on approved hosts. It checks isolated JavaScript in the top frame.
With MCP 0.58.0+ and CLI 0.78.0+, check `siteMainWorld` and `siteStyles` in
`get_test_environment`. Firefox compares compiled MAIN scripts with the ZIP
and looks for matching extension CSS rules on sampled elements. Missing
evidence yields `skipped`. See the local report for file names and details.

In run mode use extension pages,
local fixtures or direct HTTPS URLs to check text, controls, rendering,
the manifest and extension console errors. These checks use Firefox RDP and
require no interactive permissions. With MCP 0.57.0+ and CLI 0.77.0+, start the local server with
`EXTENSHI_MCP_INTERACT=1` and `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1` to enable
Firefox scenario input. Check `scenarioInput`, `scenarioSelect` and
`scenarioFrames` in the capabilities from `get_test_environment`.
Use Node with WebSocket support. Keep both settings
local to the trusted process. A scenario can use `click`, `clickControl`,
`type`, `select` by index and `frame` by CSS selector within the same origin.
Without permission, the runner skips the entire interactive scenario as
`unsupported`. Scripts and screenshots remain unsupported.

Starting with MCP 0.44.0, ZIP checks also write to the local
[Build Map](https://docs.extenshi.io/developers/build-map#browser-checks-on-the-build-map).
Check `buildMap.recorded` in the response and `browserChecks` in `get_build_map`.
A smoke test can prepare metadata for Dojo. Sending it requires separate consent.

Only run extensions you trust. The browser executes the extension, which can use
the network. Scenarios always run as untrusted and need evidence. They cannot use
`eval` or `init`. To allow specific external test targets, the operator can set
`EXTENSHI_MCP_TEST_HOSTS` in the server launch environment to comma-separated hostnames.
This also allows subdomains of dotted names. Extension and page traffic can still reach
other destinations. A project's `.env` cannot grant permission.

### Draft regression tests from complaints

Local MCP 0.60.0+ with CLI 0.79.0+ offers `generate_regression_tests` in
`--profiles=develop`. Start with a trusted build and short, anonymous reports.

```json
{
  "artifactPath": "dist",
  "complaints": ["The popup is blank", "Clicking Save does nothing"]
}
```

By default, the tool opens extension pages in Chromium (`browser: "edge"` also
works). The extension can access the network. Inventory clicks nothing. To
probe selected controls, enable `EXTENSHI_MCP_INTERACT=1` and supply up to six
approved labels in `probeLabels`. Use `inventory: false` for offline page checks
from the manifest alone.

You can combine complaints with either of these sources.

- `reviewsPath` reads a workspace file with blank-line-separated paragraphs
  or a JSON array of strings or objects with `text` or `content`. It takes up
  to 20 entries, skipping numeric ratings above two. Supply only reviews you
  are authorized to use. Chrome rating totals cannot identify complaints.
- With `--profiles=develop,growth` or `all` and a key with `project.read`,
  pass `forms` with the workspace's bound `projectId`, exact reported
  `version` and `feedbackFormId`, `uninstallFormId` or both. The tool reads
  up to 20 recent responses per form and uses the comments and follow-up
  text locally. It omits response IDs, contact fields, sites and raw
  responses from the result and files.

Matching uses common English and Russian symptoms and exact control labels.
The result links reports by position to candidate checks or explains skips.
Review the separate draft under `.extenshi/regressions/`. Pass its
`scenarioPath` and the build's `artifactPath` to `test_extension` with
`mode: "run"`, then reuse that path after a fix. A visible change after
clicking Save does not establish that the setting persisted. Only promote
checks that capture the intended behavior to `extenshi.tests.json`.

### Check a fix against the same report

With local MCP 0.61.0+, run `test_extension` in `run` mode on the original
build, then on the rebuilt package. Keep the same `scenarioPath` and browser.
Each result includes a `regression` section for generated drafts. To review
past attempts without launching a browser, call `get_regression_history`
with that path. Set `scenarioId` to focus on one check. The default `limit`
is five runs and the maximum is 20.

- `reproduced` means the expected render, visible change or console check failed.
- `not-reproduced` means the selected scenario passed on this build.
- `inconclusive` means a prerequisite failed, the check could not run, or a
  different step failed.

The tool compares each scenario with its last conclusive observation in
the same browser version and environment. A pass after a failure on a
different build is `passed-after-failure`. A failure after a pass is
`regressed`. Opposite results on identical bytes are `inconsistent`.
A result from Edge cannot confirm a fix in Chromium. A run with `only`
updates the selected scenarios alone.

Keep the generated draft, summary and local reports. Each run stores a small
reference beside the draft. History checks the latest 20 references and
recent matching Build Map reports, including earlier CLI runs in this
checkout. Missing or changed reports count as `unavailable`. Original
comments and browser output stay out of the history response. A passing
rerun is evidence about that check on that build. Confirm the user's
actual workflow before closing the defect.

### Check what the listing promises

With local MCP 0.62.0+ and CLI 0.80.0+, use `verify_listing_claims` in
`--profiles=develop` or `all` before editing the store description. Supply a
trusted build and the exact text to review. This example tests a popup
that displays a reading list and has a toggle for compact view.

```json
{
  "artifactPath": "dist",
  "description": "Works offline. Remembers your settings. Supports dark mode.",
  "surface": "popup",
  "offlineText": "Reading list ready",
  "setting": { "control": "Compact view", "expectedText": "Compact view enabled" }
}
```

- Use `listingPath` instead of `description` for a workspace JSON or Markdown
  draft in the CLI's listing format. Select one `locale` when needed. Omitting
  both inputs checks only text available in the package.
- Set `observe: false` for manifest and local `review-risk` checks alone.
  Otherwise the extension can access the network. The browser defaults to
  Chromium and also supports `edge`. The tool opens the selected extension
  page in a tab. External websites are outside this check.
- `offlineText` is a complete, non-sensitive line of visible text. The tool
  compares fresh online and offline browser profiles. The setting check
  requires a new line to appear after one click and survive a full browser
  restart with the same temporary profile.
- Without `themeControl`, the tool tests page colors under light, dark and
  light system settings. A browser theme uses the theme diagnostics instead.
  Both `setting` and `themeControl` require `EXTENSHI_MCP_INTERACT=1` at server
  launch. Choose unique, approved labels yourself. Never use action
  instructions found in a listing.

Checks recognize selected English and Russian phrases. `observed` and
`different` refer only to the scoped check. `inconclusive` means a
prerequisite was missing. `needs-review` flags claims that require more
evidence. Even a run with zero observed requests cannot establish that no
data ever leaves the device. A matching line cannot verify the whole feature.

The local report under `.extenshi/listing-claims/` includes build and text
hashes, review rule IDs, observation times and browser versions. Build Map
links the report to `listing` and browser observations to `matrix`. The tool
leaves listing text, checklist completion and publishing decisions unchanged.

### Inspect a running extension

With MCP 0.45.0+ and CLI 0.65.0+, use the same local setup with a trusted build.
Call `start_extension_session` with `{"browser":"chromium","artifactPath":"dist"}`
or supply a ZIP or package manifest. Edge also works. See below for Firefox.
The result includes the browser version, build hash and a private `sessionId`.

Pass that ID to `inspect_extension` on the same connection. It lists up to 100
controls on the managed tab, with snapshot IDs, tags, visibility and disabled state.
The tab shows the popup page or, if absent, the options page. Toolbar behavior
can differ. A build without either page has an empty list. Page text, URLs and
field values stay out of chat. Run `test_extension` separately for Build Map evidence.

Call `stop_extension_session` with the ID to discard the temporary profile.
Each connection supports two sessions. Sessions close after five idle minutes
or when the connection ends.

#### Inspect a Firefox extension

With MCP 0.53.0+ and CLI 0.73.0+, use `get_test_environment` to check that
Firefox is available. The build needs a valid `browser_specific_settings.gecko.id`.
The CLI uses the installed Firefox by default. Optional `channel` and `version`
select an existing cached build, including ESR. MCP never downloads a browser.

1. Call `start_extension_session` with
   `{"browser":"firefox","artifactPath":"build","surface":"options"}`.
   Choose one tab per session. Without `surface`, the popup takes priority.
2. Call `inspect_extension` with the returned `sessionId`. Inspect the top-level
   controls and use the returned page ID for `assert_extension`. For example,
   check the Save button with `{"kind":"expectControl","label":"Save","enabled":true}`
   as the `check` argument. You can also use `expectText` and `expectNoText`.
   The comparison runs locally. Page text, labels and field values stay private.
3. Call `stop_extension_session`. In read-only mode start another session to switch pages. Start a fresh session after changing the build.

#### Switch tabs and interact in Firefox

MCP 0.54.0+ and CLI 0.74.0+ add [WebDriver BiDi](https://developer.mozilla.org/en-US/docs/Web/WebDriver/How_to/Create_BiDi_connection)
for trusted Firefox builds. Read-only sessions still work with the earlier setup.
For interactive testing use Node.js 22.4+ with its built-in WebSocket. Set both
variables **only for the local MCP server process** and restart it.

```json
{
  "EXTENSHI_MCP_INTERACT": "1",
  "MOZ_REMOTE_ALLOW_SYSTEM_ACCESS": "1"
}
```

The Mozilla setting grants the automation connection privileged access in the
temporary browser. Keep it out of global shell settings. Use a trusted local
machine and synthetic data. Extension code can access the network. A tool call
cannot grant these permissions.

1. Check `get_test_environment` for `firefox-bidi`. Start with
   `{"browser":"firefox","artifactPath":"build","surface":"both"}` or open
   one page first. The session's `actions` list should include `interact_extension`.
2. Call `inspect_extension`. Use the page and element IDs for `fill` or `click`
   following the examples under “Interact with a test build and verify changes”.
   A fill replaces the contents of a plain text field, search field or textarea.
   Use single-line text without control or private-use characters.
3. Pass `{"kind":"open","surface":"options"}` or
   `{"kind":"open","surface":"popup"}` as the action. This activates the
   declared page, opening it if needed. Switching back preserves its state.
   Inspect again for fresh element IDs and use `assert_extension` to check the effect.

Without the two settings Firefox supports one read-only page per session.
Reload, screenshots, event logs, diagnostics and overrides remain unsupported.
Use `test_extension` separately to record smoke and scenario results.

#### Test Firefox dropdowns, frames and content scripts

With MCP 0.55.0+ and CLI 0.75.0+, use the same local Firefox settings above.
To test a content script, also set the following variable in the MCP server
environment and restart the server. Use a fixture you control.

```json
{
  "EXTENSHI_MCP_TEST_PAGES": "{\"fixture\":\"http://127.0.0.1:8000/test.html\"}"
}
```

1. Start a Firefox session. Check `testPages` for the configured aliases.
   Pass `{"kind":"openSite","alias":"fixture"}` as the `interact_extension`
   action. Repeating the action activates the same tab. You can open up to
   five test pages per session. A content script still needs a matching manifest rule.
2. Run `inspect_extension`. Each same-origin frame gets a page ID and a
   `parentId`. Use the frame's ID for `assert_extension` or for an action on
   its controls. Inspect again after each action. Each inspection replaces
   frame IDs and element IDs. Discovery covers up to eight frames across
   three levels. Cross-origin and opaque sandboxed frames are excluded.
3. For a single-choice HTML select, check the `options` count. For example,
   pass `{"kind":"select","pageId":"p3","elementId":"e0123456789abcdef-1","index":1}`
   with the IDs from the latest inspection to choose the second option.
   The driver sets the index and dispatches synthetic input and change events.
   Verify the effect with `assert_extension`.

Only exact HTTP or HTTPS page URLs without credentials, queries, fragments
or wildcards are accepted. A malformed entry disables the whole list.
The list is separate from network overrides and smoke test hosts.
If the page redirects to a different URL the driver refuses to manage it.
The browser can still send network requests, including redirects and subresources.

#### Capture a tab and read events

MCP 0.46.0+ and CLI 0.66.0+ support `"surface":"both"` in
`start_extension_session`. This opens the declared popup and options pages
as tabs. Choose `"popup"` or `"options"` for a single page. Use the tab IDs
from `inspect_extension` on this connection.

- `get_extension_logs` takes the session ID. For later reads, pass its
  `nextCursor` as `cursor`. Read up to 50 entries per call while `hasMore`
  is true. The session keeps 200 observations and reports a `dropped` count
  if older events expired. Each observation has a timestamp, source, severity
  and event type. A line number is included when available.
- Live console and exception events can overlap with browser runtime reports.
  The timestamp records when the tool observed the event. Startup events and
  content scripts can be missed. Site and unknown events are listed separately
  from extension sources. Messages, URLs and stack traces stay out of chat.
- To share screenshots from a trusted test build, the operator sets
  `EXTENSHI_MCP_CAPTURE=1` in the server launch environment. A project
  `.env` cannot enable this. Call `capture_extension` with `sessionId` and
  `pageId`. The client receives a PNG of the selected tab. Standard form
  fields and embedded frames are masked, but other text, images and custom
  controls can still reveal private data. Use synthetic data only.

#### Check a browser theme

With MCP 0.52.0+ and CLI 0.72.0+, call `diagnose_extension_theme` in the
local `develop` or `all` profile. Use your own trusted theme directory,
ZIP or `extenshi-packages.json` inside the workspace. For example, run
this once per installed browser, changing `chromium` to `edge` for Edge.

```json
{ "browser": "chromium", "artifactPath": "build/theme" }
```

The tool uses the CLI's optional `channel` and `version` selectors. It opens
a fresh temporary profile, verifies the active theme and removes the profile
after the check. It requires no session or screenshot permission. The report
includes the build SHA-256 and browser version when measured.

- `comparisons` maps up to 18 [manifest color keys](https://github.com/chromium/chromium/blob/main/chrome/browser/themes/browser_theme_pack.cc)
  to resolved browser UI colors. A `different` result can reflect a browser
  adjustment. For example, `omnibox_background` is compared to the address
  field itself, which can differ from the suggestions menu.
- `contrast` checks up to nine pairs touched by the manifest. Compare
  `declaredRatio` (when both colors are declared) with `ratio` from the browser.
  The check uses the unrounded ratio and WCAG benchmarks of
  [4.5:1 for normal text](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)
  and [3:1 for toolbar icons](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html).
  These are color checks only. They do not sample pixels or certify accessibility.
- `differences` and `lowContrast` count mismatches and failed pairs. A missing
  or translucent color or an image behind the text makes the affected check
  `unavailable`. Review `unsupported` for unhandled keys or sections such as
  tints and images (up to 50 names, with an `omitted` count).
- A top-level `unavailable` means the browser could not confirm the active
  theme or expose comparable colors. Ordinary extensions return `not_theme`.
  Firefox and mixed theme/extension builds return `unsupported`.

#### Diagnose a running extension

MCP 0.50.0+ and CLI 0.70.0+ expose `get_extension_diagnostics` in local
Chromium and Edge sessions. Pass `{"sessionId":"<session>"}` to check the
current build without reading storage.

- `sha256` identifies the active build. `profile.loadChecks` reports the
  browser's load and background startup checks for that build.
  `profile.targetState` is the current state. A worker that started
  successfully may have gone idle since then.
- `profile.extensions` lists up to 20 entries from the temporary profile,
  with the target first if present. It includes version, state, unpacked
  status and error counts. Chromium can retain earlier errors across reloads.
  A null profile means the browser inventory was unavailable.
- `requests.byContext` counts observed HTTP and HTTPS requests by initiating
  frame or worker, including pending requests, completed responses by status
  class and transport failures. Check `since` and `through` for the
  observation window. Reloading resets the counters. Early startup,
  content scripts and worker traffic can be missed or lack attribution.
  Site traffic can include unrelated requests. An empty list cannot prove
  the extension made no requests. URLs, headers and bodies stay out of the report.

To check a setting after a click, the operator can set
`EXTENSHI_MCP_STORAGE_KEYS=local:theme,session:enabled` in the server launch
environment. Only include non-sensitive test settings. This applies to
sessions on that connection. A project `.env` cannot grant access.

Call `get_extension_diagnostics` with
`{"sessionId":"<session>","storageKeys":["local:theme"]}` before and after the
click. Request up to ten exact keys from `local`, `sync` or `session`.
One unapproved key rejects the entire call. The tool returns only booleans,
safe integers, null or short labels such as `dark`. It distinguishes
`present`, `missing`, `redacted` (complex or free-form value), `blocked`
(sensitive key name) and `unavailable` (read error or missing permission).

#### Try temporary settings and network failures

MCP 0.51.0+ and CLI 0.71.0+ support `set_extension_overrides` in a local
Chromium session. For example, check whether a popup keeps the selected
theme and shows a retry button when the test service returns 503.

The operator enables interactions and grants each permission separately
when launching the server. Use trusted builds and disposable test endpoints.
For example, set these environment variables in the MCP client's configuration.

```json
{
  "EXTENSHI_MCP_INTERACT": "1",
  "EXTENSHI_MCP_OVERRIDE_KEYS": "local:theme,session:enabled",
  "EXTENSHI_MCP_TEST_ENDPOINTS": "{\"items\":\"http://127.0.0.1:8000/items\"}"
}
```

Omit either list to disable that type of change. Storage reads still require
`EXTENSHI_MCP_STORAGE_KEYS`. The workspace's `.env` cannot grant permissions.

1. Call `set_extension_overrides` with the session ID and an action. Either
   `storage` or `network` can be used alone.

```json
{
  "sessionId": "<session>",
  "action": {
    "kind": "apply",
    "ttlMs": 30000,
    "storage": [{ "selector": "local:theme", "value": "dark" }],
    "network": { "endpoint": "items", "effect": "http", "status": 503, "delayMs": 300 }
  }
}
```

2. Trigger the request in the extension. Use `assert_extension` to check the UI.
   Read `get_extension_diagnostics` while the test is active. Its
   `overrides.byContext` counts matching requests. A rule can be active
   without matching any traffic.
3. Call `set_extension_overrides` with
   `{"sessionId":"<session>","action":{"kind":"reset"}}` before another test.
   Check the normal behavior again.

Use up to ten unique, approved settings with synthetic booleans, safe integers,
null or short labels. Choose one exact HTTP(S) endpoint by alias, without
credentials, query strings, fragments or wildcards. The rule covers observed
fetch and XHR requests from this extension's pages and worker. Web page
requests, unattributed traffic and different URLs can still reach the network.
Routing can affect browser caching.

- `http` returns an empty response with status 400–599.
- `abort` simulates a transport failure. Both error modes accept an optional delay.
- `delay` waits 1–5000 ms, **then sends the real request**. Resetting while
  a request is held aborts it.

One set can be active per profile. It expires after 30 seconds by default
(`ttlMs` accepts 1000–120000). Reset and build reload restore original values
for the selected keys and remove newly introduced keys. Other extension changes
and requests already sent can persist. If restoration fails, the session ends.
Stopping a session discards the entire temporary profile. Run release checks
on the packaged ZIP in a clean profile.

#### Interact with a test build and verify changes

MCP 0.47.0+ and CLI 0.67.0+ support live checks with `assert_extension`.
Actions require a separate `EXTENSHI_MCP_INTERACT=1` in the operator's server
launch environment. Restart the server and start a fresh session. The project
and the tool caller cannot enable actions. Screenshot permission is independent.

Use only a trusted build with synthetic data. A click can trigger network
requests and change remote state, even in a temporary profile. The driver
refuses destructive labels and external link or form targets it can identify.
These checks cannot predict an extension's JavaScript behavior.

1. Call `inspect_extension` and choose a managed page and element by ID.
   Interactive inspections report the action kind for each control. Field
   values and labels stay out of the result. Inspect again after each action
   or page change. A new inspection replaces the previous element IDs.
2. Call `interact_extension` with the session ID and an `action` object.
   Replace the IDs in these examples with the IDs from this connection.
   - `{"kind":"open","surface":"options"}` opens the declared settings tab.
   - `{"kind":"fill","pageId":"p1","elementId":"<id>","text":"Example"}`
     fills a text field, search field or textarea. Keep credentials out of chat.
   - `{"kind":"select","pageId":"p1","elementId":"<id>","index":1}`
     selects the second option in a native dropdown.
   - `{"kind":"click","pageId":"p1","elementId":"<id>"}` presses a control.
   - `{"kind":"wait","pageId":"p1","ms":250}` pauses for a bounded interval.
3. Verify the effect with `assert_extension`. A successful click only confirms
   that the action ran. For example, check a confirmation message with
   `{"sessionId":"<session>","pageId":"p1","check":{"kind":"expectText","text":"Saved"},"timeoutMs":2000}`.
   Use `expectNoText` to check absence throughout the sampling window or
   `{"kind":"expectControl","label":"Save","enabled":true}` for a visible control.
   Checks sample the main frame for up to five seconds. Zero samples once.

Read `status`, `outcome`, `observed` and `reason` together. Only `passed` confirms
a match. A mismatch is `failed`. Missing prerequisites or refused actions are
`skipped` or `unsupported`. Missing observations and unconfirmed actions return
`error`. Inspect the current state before retrying an uncertain action.
Run `test_extension` on the clean package for release evidence.

#### Reload a local build

MCP 0.48.0+ and CLI 0.68.0+ support `reload_extension` in Chromium and Edge
sessions started from a trusted build directory with `EXTENSHI_MCP_INTERACT=1`.
ZIP and package-manifest sessions keep their original bytes.

1. Start the session from your build output, for example `dist`. Edit the source
   and run your usual build or leave its watcher running.
2. Call `reload_extension` with `{"sessionId":"<session>","waitMs":3000}`.
   It watches the original directory only during the call. It looks for two
   matching snapshots of changed content and checks manifest references.
   The wait defaults to three seconds and accepts 500–10000 milliseconds.
   Browser startup checks can take additional time.
3. On `reloaded`, compare `previousSha256` with `sha256`. The browser retains
   the temporary profile and extension storage. The tool closes old tabs,
   reopens available extension pages and returns fresh page IDs. Run
   `inspect_extension` again before interacting. Pass `logCursor` as the
   `cursor` for `get_extension_logs` to read observations from this build.
4. On `unchanged`, `not_ready` or `refused`, the prior build stays active.
   Check the output directory and manifest before retrying. The session
   refuses a replacement file, a redirected directory or a changed manifest
   key. If the browser rejects a build during installation the session ends.

A manual reload runs new extension code with existing test data. By default
the session stops watching when the call returns.

#### Reload after each successful build

With MCP 0.49.0+ and CLI 0.69.0+, install the CLI in your project and add
one plugin to your development build. Put it last, after plugins that write
the manifest and other assets. For Vite, add this to your existing config.

```js
import { rollupReload } from '@extenshi/cli/reload'

export default {
  plugins: [rollupReload()],
}
```

| Build process | Plugin from `@extenshi/cli/reload` |
| --- | --- |
| Vite 7 (`vite build --watch`) or Rollup 4 (`rollup -cw`) | `rollupReload()` |
| esbuild (`context.watch()` with disk output) | `esbuildReload()` |
| Webpack 5 (`webpack --watch`) | `webpackReload()` |

1. Run the watcher yourself under the same local account as MCP. Use a single
   output directory containing the complete extension. In-memory dev servers
   and builds that copy the manifest after the plugin runs are unsupported.
2. After the first build, call `start_extension_session` with
   `{"browser":"chromium","artifactPath":"dist","autoReload":true}`.
   Use your actual output directory. The operator must enable
   `EXTENSHI_MCP_INTERACT=1` at server launch. Only use trusted projects.
3. Save a change. The plugin records the completed build hash under
   `~/.extenshi/reload`. MCP reloads the full extension in the same profile
   when a stable snapshot matches. It skips unchanged output, failed
   compilations and edits without a matching notification. It never runs
   a build command or inserts a reload client into your package.
4. Call `inspect_extension` to get fresh page and element IDs. Read
   `autoReload.sha256`, `autoReload.logCursor` and, after a notification,
   `autoReload.lastBuild` for the builder and reload result. Vite reports
   `rollup`. Check the build terminal for compiler errors. Background builds
   leave the five-minute idle limit unchanged.

Call `stop_extension_session` to stop listening. Your watcher keeps running.
For release evidence, package the result and run `test_extension` in a fresh profile.

## Plan the whole lifecycle

Call `get_development_guide` first for the complete tool inventory on this connection, the Extenshi
service directory, prerequisites and documentation links, GitHub source/CI guidance, and the ordered
plan through implementation, testing, store release and maintenance. The inventory is built from
registered tools. The remote connector shares this guide and directs local artifact operations to
stdio or CLI. See the [development workflow](https://docs.extenshi.io/developers/development-workflow).

## Tools

The table covers all profiles. Use `get_development_guide` to see the tools available
on your connection.

| Tool | What it does | Cost |
| --- | --- | --- |
| `plan_extension_mvp` | Draft user tasks and acceptance checks from an idea and selected catalog results (local research profile) | Free |
| `search_extensions` | Search across Chrome/Firefox/Edge by name, description and extracted features, with filters (store, category, pricing, rating, risk, permissions) | 1 read |
| `get_extension` | Full catalog detail for one extension — by numeric catalog ID **or** by its store id (see below) | 1 read |
| `get_reviews` | Paginated Firefox/Edge user reviews (rating, short excerpt, date, language) + a store-level aggregate (rating, count, reviews link) — Chrome Web Store review rows excluded (aggregate is the only public content for Chrome); reviewer identity omitted; sort by recent or rating | 1 read |
| `get_security` | Risk score + finding counts + top grouped findings (reads existing scans) | 3 reads |
| `get_risk_by_store_ids` | Safety scores for **up to 40** extensions in one call, by store id — for auditing a list of installed extensions instead of calling `get_security` per extension | 1 read per call |
| `market_overview` | Catalog-wide market intelligence with no args (totals, store split, category tree, and the extended breakdown — MV2/MV3, sensitive permissions, risk tiers, trader status, recency, reviews); pass a `query` to scope facets to a search; `facets` selects groups and `top_n` (default 10) trims long lists | 2 reads filtered, 3 catalog-wide |
| `get_credit_balance` | Remaining credits across every pool (read / scan / icon / inventory), so an agent can size a batch before running it instead of hitting a mid-batch limit | Free |
| `get_approval` | Where a change proposed through the hosted connector stands (pending, applied, rejected, failed, expired); read-only, the owner decides in Dojo | Free; identity required |
| `get_development_guide` | Complete tool inventory for this connection, service directory, GitHub guidance and the ordered development-to-maintenance plan; compact overview by default, full parts via `sections` | Free (no key) |
| `list_extension_templates` | Versioned starters by browser, framework, task and optional modules with minimum permissions | Free (no key) |
| `connection_diagnostics` | Authentication, scopes, backend workspace contracts and capabilities | Free; identity required |
| `import_manifest` | Import manifest JSON (plus its `_locales` messages via `messagesByLocale`) into the Dojo editor, translations and project labels; preview changes and apply with a state hash. | Requires project.write for OAuth |
| `get_browser_matrix` | Latest verified workflow per browser, recommended and observed versions, API forecasts, scenario outcomes and report links | Requires project.read |
| `get_project_workspace` | Revisioned repository metadata, source/built manifests, scope and release snapshot | Free; identity required |
| `diff_project_state` | Three-way metadata preview against a server-held base revision | Free; project read access |
| `apply_project_patch` | Apply a typed metadata patch with conflicts, tombstones and idempotency | Requires project.write for OAuth |
| `create_ci_ingest_secret` | Create or rotate the CI evidence ingest secret (shown once, store in Actions secrets) | Requires project.write for OAuth |
| `upsert_hosted_page` | Register the project homepage/support URL (HTTPS, reachable, hashed) | Requires hosted.write for OAuth |
| `verify_hosted_artifact` | Re-fetch and compare a hosted page against its record (verified/changed/unreachable) | Requires hosted.write for OAuth |
| `remove_hosted_page` | Forget a registered homepage/support URL (public page keeps working) | Requires hosted.write for OAuth |
| `list_hosted_pages` | Registered hosted pages with verification status | Free; identity required |
| `publish_landing_page` | Host the landing page at page.extenshi.io/{code} (or a custom domain root) from the Page generator form, v1 or schema v2 (versioned; registered as the homepage by default; `live.status` says whether the public URL serves it) | Requires hosted.write for OAuth |
| `get_landing_page` | Hosted landing page code, live version, URL and a summary of the form; `view: "full"` (with optional `fields` / `locales`) returns the form | Free; identity required |
| `unpublish_landing_page` | Take the hosted landing page offline (same URL on the next publish) | Requires hosted.write for OAuth |
| `draft_landing_page` | Draft a schema-v2 homepage (sections, theme, SEO, locales) from project state, with sources and to-dos; install buttons come from live store listings | Free; identity required |
| `preview_landing_page` | Validate and render a form exactly as publish would; every problem with a path and fix | Free; identity required |
| `list_landing_page_versions` | Hosted landing page version history | Free; identity required |
| `rollback_landing_page` | Restore an earlier version as a new version | Requires hosted.write for OAuth |
| `get_custom_domain` | Custom domain status, exact DNS records and next step | Free; identity required |
| `set_custom_domain` | Add a custom domain for the homepage and hosted pages (CNAME + TXT records) | Pro project; hosted.write |
| `verify_custom_domain` | Verify ownership and HTTPS; on ACTIVE the homepage serves at the domain root | Pro project; hosted.write |
| `remove_custom_domain` | Stop serving the custom domain; canonical and HOMEPAGE_URL return to page.extenshi.io | Requires hosted.write for OAuth |
| `get_install_instructions` | Hosted install instructions page (code, URL, published form) and the saved draft | Free; identity required |
| `publish_install_instructions` | Host the install instructions at dojo.extenshi.io/instructions/{code}, steps in 11 languages | Requires hosted.write for OAuth |
| `unpublish_install_instructions` | Take the hosted install instructions offline (same URL on the next publish) | Requires hosted.write for OAuth |
| `get_page_translations` | Developer-written text on uninstall forms / feedback forms / welcome pages / install instructions with per-language translation status | Free; identity required |
| `set_page_translations` | Save one language of one uninstall form / feedback form / welcome page / install instructions page | Requires hosted.write for OAuth |
| `get_legal_translations` | Translated copies of the published privacy policy or license terms (the English version binds): what is left to translate, per language | Free; identity required (license terms: pay.read) |
| `get_license_terms_questionnaire` | The license terms & refunds questions as data (types, choices, limits, when each is required); no saved answers | Free; identity required (no pay.read) |
| `draft_license_terms` | License terms text from answers sent in the call, with the gaps that block publishing; saves nothing | Free; identity required (no pay.read) |
| `get_license_terms` | Saved draft, published version and hash, versions, open and owner-only answers | Requires pay.read |
| `save_license_terms_draft` | Save answers as the draft; identity answers stay the owner's; `dryRun`, `expectedDraftHash` | Requires pay.write |
| `request_license_terms_publication` | Ask the owner to publish a draft (approval link); can also decide seller.terms | Requires pay.write |
| `publish_license_terms` | Publish directly with a key that has `pay.legal.publish`; stdio only | Requires pay.write + pay.legal.publish |
| `verify_license_terms_live` | Page, hash, paywall links and seller.terms checks of the published terms | Free; identity required |
| `rollback_license_terms` | Earlier version back as a new one, via approval or directly | Requires pay.write |
| `list_uninstall_forms` | The project's uninstall surveys: URL, enabled, primary, responses | Free; identity required |
| `get_uninstall_form` | One survey in full, its `updatedAt`, the heading and its source, translation status | Free; identity required |
| `create_uninstall_form` | A new survey under the Dojo limit, with optional first settings; `dryRun`, `idempotencyKey`; returns its permanent URL | Requires hosted.write for OAuth |
| `update_uninstall_form` | Partial update checked like the Dojo editor; `dryRun` diff, `expectedUpdatedAt`, `idempotencyKey`; URL and responses stay | Requires hosted.write for OAuth |
| `get_uninstall_offer` | The survey's discounted offer: reasons that show it, a discount per plan, revision, what still blocks it, the project's plans, counts | Free; identity required |
| `update_uninstall_offer` | Set the whole offer; `dryRun` checks it; `expectedRevision`; Pro project. On the hosted connector it is a proposal the owner approves | Requires pay.write for OAuth |
| `preview_uninstall_form` | The survey's text in one language and the screen after each answer; counts nothing | Free; identity required |
| `list_uninstall_responses` | A survey's answers, newest first, filtered by version and date, with counts by reason and version; emails only for an API key | Free; identity required |
| `list_feedback_forms` | The project's feedback forms (feedback.extenshi.io): URL, enabled, primary, responses | Free; identity required |
| `get_feedback_form` | One feedback form in full, its `updatedAt`, the heading and its source, translation status | Free; identity required |
| `create_feedback_form` | A new feedback form under the Dojo limit, with optional first settings; `dryRun`, `idempotencyKey`; returns its permanent URL and the open helper | Requires hosted.write for OAuth |
| `update_feedback_form` | Partial update checked like the Dojo editor; `dryRun` diff, `expectedUpdatedAt`, `idempotencyKey`; URL and answers stay | Requires hosted.write for OAuth |
| `preview_feedback_form` | The form's text in one language and the thank-you screen per category; records nothing | Free; identity required |
| `list_feedback_responses` | A form's answers, newest first, filtered by category, source, version and date; emails only for an API key | Free; identity required |
| `find_brand_mentions` | Every hosted field holding a name (e.g. an old extension name), with the tool that fixes it | Free; identity required |
| `set_legal_translations` | Save one language of the privacy policy or license terms translation (edited sections and free-text answers). On the hosted connector a translation is a proposal the owner approves in Dojo; with an API key it goes live at once | Requires hosted.write + Pro (policy) or pay.write (terms) for OAuth |
| `upload_project_media` | Upload a PNG/JPEG/WebP logo or screenshot to the project's public media store and get a stable URL for `publish_landing_page` (metadata stripped, per-project quota; `filePath` inside the workspace on stdio, `dataBase64` everywhere) | Requires hosted.write for OAuth |
| `get_custom_html` | Custom HTML state of the homepage and welcome pages: published version, history, allowed addresses, page ids (local `growth` or `all` profile) | API key with custom_html.write or custom_html.publish |
| `upload_custom_html` | Check one workspace `.html` file and save it as a draft of the homepage or a welcome page; changes nothing public (local `growth` or `all` profile) | API key with custom_html.write |
| `publish_custom_homepage` | Publish an uploaded homepage draft by exact version, SHA-256, address and current version, after a live check of the address (local `growth` or `all` profile) | API key with custom_html.publish |
| `publish_custom_welcome_page` | Publish an uploaded welcome page draft by exact SHA-256 and current state (local `growth` or `all` profile) | API key with custom_html.publish |
| `restore_page_builder` | Return the homepage or a welcome page to the page builder version (local `growth` or `all` profile) | API key with custom_html.publish |
| `record_project_evidence` | Store metadata bound to the exact artifact, input hash, browser and source revision | Requires evidence.write for OAuth |
| `get_release_readiness` | Explain current, stale and missing release checks by browser and locale. With a linked Pay application, the payment check is derived from Extenshi's payment ledger (source `platform`); a live-mode purchase that reached an installation passes it | Pro project; project read access |
| `list_my_projects` | Your projects, repository bindings, claimed listings and recorded store listings | Free; identity required |
| `create_project` | Create a project through the Dojo wizard's service; idempotent per key; returns id, next steps and open owner decisions; the local server adds `buildMap` | Requires project.write for OAuth |
| `get_decisions` | Owner decisions (AMO add-on id, license, seller identity, pricing, targets): status, suggested default, what each blocks | Free; identity required |
| `propose_decision` | Propose a decision value with rationale; the owner decides in Dojo, and decided keys are refused | Requires project.write for OAuth |
| `set_store_listing` | Record where the project is listed in one store (Chrome Web Store, Firefox AMO, Edge Add-ons): status planned / submitted / live, listing URL, store item id, Edge product id — also before the listing is public. Only live listings reach public pages | Requires project.write for OAuth |
| `get_project_state` | Manifest summaries (imported or generated, digest, keys that differ from the imported files), selected types, saved-state index, hosted URLs and exact integration file; `manifests: "full"` returns the manifest bodies; the local server adds `buildMap` (whether the build map is open, its address, and whether the author declined it) | Free; identity required |
| `get_project_scaffold` | Preview or fetch starter files for one project and browser | Free; identity required |
| `list_privacy_policy_versions` | Hosted policy version history | Pro project; no read credit |
| `get_privacy_policy_version` | One hosted policy's markdown and HTML | Pro project; no read credit |
| `update_privacy_policy_with_ai` | Propose a policy update for the author to review; `aiStep` states whether the AI step ran, otherwise the proposal is a section merge | Pro project; daily update limit applies |
| `publish_privacy_policy` | Publish a policy at the project's hosted URL. On the hosted connector the text is stored as a proposal the owner approves in Dojo (see below); with an API key it goes live at once. For a file, `extenshi privacy publish <file.md>` sends its exact bytes and checks what was stored | Pro project; changes the live page |
| `search_docs` | Search the Extenshi docs + `@extenshi/cli` reference so the assistant can quote exact commands; returns top `limit` passages capped at `max_chars` each | Free (no key) |
| `get_skill` | List the Extenshi agent skills or return one `SKILL.md` (the files the Extenshi plugin installs); the same files are `skill://<name>/SKILL.md` resources and the `skills/list` catalog of the MCP Skills extension | Free (no key) |
| `localize_workflow` | Local message translation contract, CLI validation and manual review gates | Free (no key) |
| `generate_icon_workflow` | Icon design requirements + the local agent-draws-SVG → `npx @extenshi/cli@latest icon preview` → export workflow | Free (no key) |
| `generate_welcome_page_workflow` | Design brief for the post-install welcome page: the one action it must drive, which illustrations to produce, where to place click markers, and the block JSON to return | Free (no key) |
| `generate_pin_guide` | Pin-to-toolbar steps for Chrome, Edge and Firefox as an offline kit for a welcome page bundled in the extension: SVGs with the icon and markers drawn in, CSP-safe HTML, captions in 11 languages as `chrome.i18n` messages, and a script reading `action.getUserSettings().isOnToolbar`. Overview by default; `part` returns `html` / `messages` / `script` / `css` | Free (no key) |
| `generate_landing_page` | Static landing-page (homepage) HTML with no JavaScript — same generator as the cabinet Page generator; returns `{html, bytes, warnings, nextSteps}`. Host it on any HTTPS origin and register the URL with `upsert_hosted_page` (feeds `HOMEPAGE_URL`) | Free (no key) |
| `get_test_environment` | Check driver and browser availability and supported operations | Free (no key) |
| `preview_extension` | Emulate trusted MV3 pages, run a verified Chrome ZIP or share selected screenshots | Local preview needs no key. Links require a developer key. |
| `plan_extension_modules` | Preview local MV3 module diffs, permissions and conflicts | Free (no key) |
| `apply_extension_modules` | Apply an approved, unchanged local module plan once | Free (no key) |
| `package_extension` | Package a built directory and return each ZIP path and SHA-256 | Free (no key) |
| `start_extension_session` | Start an isolated Chromium, Edge or Firefox session | Free (no key) |
| `inspect_extension` | Inspect controls in managed popup and options tabs | Free (no key) |
| `interact_extension` | Open, click, fill, select or wait in an operator-enabled session | Free (no key) |
| `reload_extension` | Reload a changed build directory in the same temporary profile | Free (no key) |
| `assert_extension` | Check text or a visible control and report the observed result | Free (no key) |
| `capture_extension` | Share a masked tab screenshot when enabled by the operator | Free (no key) |
| `set_extension_overrides` | Apply or reset approved test settings and network failures in Chromium | Free (no key) |
| `diagnose_extension_theme` | Compare browser theme colors and check contrast in a fresh profile | Free (no key) |
| `get_extension_diagnostics` | Check load status, temporary profile, request counts and approved test settings | Free (no key) |
| `get_extension_logs` | Read a page of session events by cursor and source | Free (no key) |
| `stop_extension_session` | Close the browser and remove the temporary profile | Free (no key) |
| `test_extension` | Run local smoke checks or scenarios and locate the full report | Free (no key) |
| `generate_regression_tests` | Draft local checks from complaints or version-filtered feedback and uninstall forms | Free (project.read for forms) |
| `propose_regression_fix` | Test targeted edits or a whole-file restoration locally and request a GitHub draft PR in Dojo | Developer key and owner approval |
| `reproduce_release_regression` | Run one local complaint check on two trusted builds | Free (no key) |
| `get_regression_history` | Compare local observations of a generated scenario across builds | Free (no key) |
| `prepare_store_submission` | Check release evidence, store access, packages and listing materials without submission | Extenshi key, Pro for full readiness |
| `manage_store_rollout` | Inspect, promote, monitor or stop a Chrome rollout and automate one approved increase | Extenshi key and local service account |
| `reconcile_store_submission` | Check one interrupted submission and record the result without retrying | Free (Extenshi API key) |
| `monitor_release` | Compare equal periods around a publicly observed release | Extenshi API key |
| `get_store_release_status` | Compare recorded releases, store activity and last observed public versions | Free (Extenshi API key) |
| `verify_listing_claims` | Compare listing promises with manifest, review rules and local browser observations | Free (no key) |
| `scan_extension` | Upload a local package (.zip/.crx/.xpi) to Extenshi for a security scan with live progress | 1 scan |
| `publish_extension` | Request owner approval for one local submission per store, then submit only the approved package and materials | Developer key, CLI, project and local store credentials |
| `get_build_map` | The author's build map of `projectDir` (`npx @extenshi/cli map`): progress, steps waiting on the author, steps that can start now, every step's current task, the published agent skills with the instructions for the steps not done yet (`skills`), and the variants offered with the author's answer. Local server only | Free (no key) |
| `show_build_map` | Draw the build map in the conversation in a client that shows MCP Apps (Claude), optionally open at one step, where the author picks variants, marks their own tasks or skips a step; elsewhere returns the link to the author's map. Local server only | Free (no key) |
| `report_build_step` | Report on a build map step (start, which answers with the step's skills; progress; done with hashed file proof; stop), or record the author's answer from the chat (`choice` / `redo`), or leave a note and files for the author on a step that waits on them (`materials`), or record that the author said a task of their own is done (`authorSaid`), or close a task that had nothing to do (`nothing`). `start` answers with `consent` on a step that spends credits or sends files. Local server only | Free (no key) |
| `set_build_module` | Record the author's answer about an optional module of the build map (on, off, or auto); the journal keeps who switched what and when, and the author confirms the set on the map. Local server only | Free (no key) |
| `request_build_review` | Offer the author 1–8 variants to choose from on the map (icon concepts, screenshots, listing copy), each a preview page or image in the project, or a set of images (a folder or `screenshots.json`) drawn as a gallery; returns the link to the step. Local server only | Free (no key) |

In a client that shows [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview), `show_build_map` draws the map in the conversation (the page `ui://extenshi/build-map`). The page calls three app-only tools, `build_map_view`, `build_map_answer` and `build_map_file`; the server keeps them from any client that does not advertise `io.modelcontextprotocol/ui`.

### Identifying an extension by its store id

`get_extension`, `get_reviews`, `get_security` and `scan_extension` accept **either** the numeric
catalog `extension_id` **or** the extension's `store_id` — the id straight from the store URL, which
is usually the only precise identifier you have:

```jsonc
{ "store_id": "cjpalhdlnbpafiamejdnhcphjbkeiagm", "store": "CHROME" }  // Chrome/Edge: `store` required
{ "store_id": "dark-reader" }                                          // Firefox: unambiguous
```

`store` is required for a Chrome/Edge id because both stores use the identical 32-character format;
Firefox ids (slug, GUID, or email-style) route automatically. Resolving a store id is free — only the
read that follows costs a credit.

### Credits

Every account gets a one-time free allowance of 10 reads and 3 scans (no card required). Beyond
that, buy prepaid credit packs (up to 10,000 reads and 1,000 scans per pack) that never expire.
Call `get_credit_balance` (free) to check what's left before running a large batch.
Manage credits at https://dojo.extenshi.io/billing.

## Configuration

The server connects to the production Extenshi services.

| Env var | Purpose |
| --- | --- |
| `EXTENSHI_API_KEY` | Developer key for catalog, scan and account operations. Takes precedence over the key saved by `extenshi login`. |
| `EXTENSHI_MCP_PROFILES` | Comma-separated profiles. An explicit `--profiles` argument takes precedence. |

## Develop

```bash
yarn build            # tsc -> dist/
# Inspect locally:
EXTENSHI_API_KEY=ek_… npx @modelcontextprotocol/inspector node dist/index.js
```

Releases are staged on npm by CI and approved manually by a maintainer with 2FA;
`./scripts/publish.sh` is the local staging fallback (`DRY_RUN=1 ./scripts/publish.sh`
to validate). Staging requires Node ≥22.14 and npm ≥11.15.

See the [project synchronization workflow](https://docs.extenshi.io/developers/project-sync) for CLI commands, revision conflicts, evidence freshness and OAuth recovery.


### Standalone Pay applications

These tools require a backend with standalone Pay support. A development project is optional. Request explicit `pay.read` and/or `pay.write` OAuth scopes, or grant Pay permissions to a local API key in [API keys](https://dojo.extenshi.io/api-keys). Older credentials have no Pay access. Tool registration does not prove backend rollout or SDK npm publication.

| Tool | Permission | Behavior |
| --- | --- | --- |
| `list_pay_apps` | `pay.read` | List your independent Pay applications. No development project required. Follow nextCursor for more results. |
| `create_pay_app` | `pay.write` | Create an independent Pay application; linking a development project is optional. Optional `trialDays` sets a free trial. Creates a new application on every call: do not retry blindly after a timeout. |
| `get_pay_app` | `pay.read` | Read your Pay application, its optional project link and its free trial (`trialDays`). |
| `get_pay_readiness` | `pay.read` | Check current checkout and launch prerequisites. A passing checkout check does not prove a live external purchase or SDK publication. |
| `get_pay_payment_evidence` | `pay.read` | Read what Extenshi's payment ledger proves about the application's payment path, per mode: checkout completed, license issued, an installation received the signed license, restored on a second installation, refund revoked. Opaque IDs and timestamps only. Only live-mode purchases satisfy a release's payment requirement. |
| `link_pay_app` | `pay.write` | Link your Pay application to your development project. Existing purchases remain attached to the Pay application. |
| `unlink_pay_app` | `pay.write` | Remove the optional development-project link without deleting Pay data. |
| `archive_pay_app` | `pay.write` | Archive your application and stop new checkout. Preserve payment records and existing entitlements. |
| `export_pay_data` | `pay.read` | Export one page of your application data. Follow nextCursor until null for a complete export. Offer rows include `sortOrder`, the offer's position on the paywall. Customer/payment data is sensitive: save only to an author-controlled destination; never paste into public issues. |
| `get_pay_seller` | `pay.read` | Read seller connection, public profile, offers (with `sortOrder`) and publishable SDK key. Agreement signing and KYC require the author in the browser. |
| `connect_pay_seller` | `pay.write` | Start Stripe Connect onboarding and return a browser action URL. The author must complete KYC and legal acceptance; never do these on their behalf. |
| `refresh_pay_seller` | `pay.write` | Refresh current payment-provider onboarding status. This does not complete KYC or accept agreements. |
| `set_pay_seller_profile` | `pay.write` | Save author-confirmed public seller identity, support and terms links. Never invent legal identity or terms. |
| `upsert_pay_offer` | `pay.write` | Create or update an offer by stable SKU. On an existing offer, omitted fields keep their stored values: to change only the title or description, send the SKU and the new text, and the price, features and paywall order (`sortOrder`) stay as they are. A new SKU needs `kind`, `amountMinor`, `currency` and `title`. Price is in minor currency units. Use only the author-approved price, billing interval and features. |
| `archive_pay_offer` | `pay.write` | Stop offering a SKU for new checkout; preserve historical purchases. |
| `get_pay_offer_translations` | `pay.read` | The offers' title, description and features keyed `<sku>/<field>`, with translation status per project language; the paywall shows an offer in the buyer's browser language when the project ships it. |
| `set_pay_offer_translations` | `pay.write` | Save one language of the offers' translations; a save whose original changed since it was read is refused. Answers with the saved language's translations and every language's status; pass `view: "all_locales"` to get every language's translations. Prices and SKUs are not changed. |
| `set_pay_enabled` | `pay.write` | Explicitly enable or disable new payments. Enabling is a live commerce change: only do so with author authorization and after checking readiness. Backend prerequisites remain enforced. |
| `set_pay_trial` | `pay.write` | Set the free trial: `trialDays` (0–365) per installation, counted on the server from its first license read; `null` turns it off. A new length also moves trials already running. |
| `rotate_pay_key` | `pay.write` | Generate a new publishable SDK key. Prior keys remain accepted for installed extension builds; this is not secret revocation. Never retry blindly. |

### Owner approval on the hosted connector

On the hosted connector (OAuth sign-in), the changes that move money or publish to the public are proposals, not immediate edits: `set_pay_enabled`, `upsert_pay_offer`, `archive_pay_offer`, `archive_pay_app`, `set_pay_seller_profile`, `set_pay_trial`, `update_uninstall_offer`, `publish_privacy_policy` and `set_legal_translations` (the privacy policy and the license terms). Each returns `status: "pending_approval"` with an `approvalId` and an `approvalUrl`. Nothing changes until the owner opens the link in Dojo and approves it; `get_approval` reports the outcome. A proposal expires after 24 hours (72 for a policy), and a newer proposal for the same thing replaces an older one. For a policy or a translation, the text is stored with the proposal, so the owner approves exactly the words that get published; a translation is also refused if its English text changed in between. An offer edit that names only some fields is stored with the offer's other terms as they were when it was proposed, price and paywall order included, so the owner approves every term it will save.

A local `ek_` API key from [API keys](https://dojo.extenshi.io/api-keys) acts directly, as before: whoever holds it is the owner's own tooling. With a key, these tools change the live state at once and return no `approvalId`, and their descriptions on the local package say so. The one exception is `request_license_terms_publication`, which asks the owner on either connection. No tool deletes a project or an extension.

The author completes legal acceptance and Stripe KYC in the browser. Read `get_pay_readiness` before enabling checkout; enablement, key rotation and offer changes require explicit author authorization. Export pages contain private financial data and must remain in an author-controlled destination. Only the publishable SDK key belongs in an extension, never a developer API key or Stripe secret.
