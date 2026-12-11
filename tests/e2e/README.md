# Browser tests

`npm run test:e2e` builds the extension four times (production and e2e, for
Chrome and Firefox) and then runs every `tests/e2e/**/*.e2e.test.ts` file with
Vitest in Node. It exits non-zero if any test fails.

```sh
source ~/.config/lectern/headless-env.sh   # on the shared dev VM
npm run test:e2e
```

Screenshots, console logs and the spike probe results (`<browser>-spike.json`,
`<browser>-player.json`) land in `.artifacts/e2e/`, which git ignores.

## Browsers

Chromium runs through Playwright. `launchChromium()` loads the unpacked build
with `--load-extension` and reads the extension id from the background service
worker's URL. Playwright is pinned to the release whose Chromium build sits in
`~/.cache/ms-playwright`. After a Playwright upgrade, run
`npx playwright install chromium`.

Firefox runs through Puppeteer and WebDriver BiDi, because Playwright's Firefox
can't load extensions. `launchFirefox()` starts `$LECTERN_FIREFOX_BIN` (Firefox
140 or later) and installs the build as a temporary add-on. Tests can't open
`moz-extension://` pages in Firefox. Each install gets a random UUID, and BiDi
refuses to navigate to extension URLs, so `extensionUrl` is Chromium only.

Both launchers return an `ExtensionSession` whose pages share one small API
(`goto`, `waitForSelector`, `evaluate`, `screenshot`, `click`, `move`). `evaluate` runs in the
page's main world. It can't see content-script variables, so the content script
reports its state through attributes on `<html>`.

## How tests inject the content script

In the real extension the background injects the content script when the user
clicks the toolbar button. Headless browsers have no toolbar to click.

`npm run build:e2e` runs WXT with `--mode e2e` and writes a separate build to
`.output/chrome-mv3-e2e` and `.output/firefox-mv3-e2e`. In that mode
`wxt.config.ts` adds one manifest entry:

```json
"host_permissions": ["http://127.0.0.1/*", "http://localhost/*"],
"content_scripts": [{
  "matches": ["http://127.0.0.1/*", "http://localhost/*"],
  "js": ["content-scripts/content.js"],
  "run_at": "document_idle"
}]
```

Match patterns ignore the port, so the script runs on every page the fixture
server serves and nowhere else. `localhost` is the same server reached as a
second top-level site, for the storage partitioning probe. The host
permissions stand in for the activeTab grant a toolbar click gives; Chrome's
`scripting.insertCSS` needs them. The production builds never get these
entries. `manifest.e2e.test.ts` checks both production manifests for them on
every run, and checks that the e2e hooks are not in the production bundles.

## Driving the player from a test

The e2e build's content script also installs a test bridge
(`src/shared/player/e2e-hooks.ts`). Tests send commands with
`command(page, {...})` from `support/player.ts`, which dispatches a
`lectern-e2e` event on `document`, and read the session state from
`data-lectern-*` attributes on `<html>` (`src/shared/player/page-attributes.ts`).
`frameProbe()` runs a spike probe inside the player frame and returns its
JSON result. `clickInFrame()` clicks an element inside the frame with a real
mouse click, which counts as a user gesture in the frame. `hoverInFrame()`
moves the mouse onto one, which expands the bar, and `chooseSpeed()` opens
the speed menu and clicks an item. All three read positions from the frame's
`layout` probe, and probe again until the layout matches the frame's current
size, because the frame grows for its menu a moment after it opens.

`support/storage.ts` reads and writes the extension's `storage.local` from the
player frame, which runs at the extension origin in both browsers.

The hooks also report every span loaded into the player
(`data-lectern-e2e-spans`) and every `sentence-start` index since the last
load (`data-lectern-e2e-started`), so a test can check that the whole article
was read in order. `data-lectern-e2e-started-ms` holds the time each of those
sentences started, in ms since the load, for pacing checks. `command(page, { cmd: 'toolbar' })` runs what a repeat
toolbar click runs in the content script. To test the background's side of a
toolbar click on Chromium, call `session.evaluateInBackground()`: in e2e
builds the service worker exposes the click handler as
`lecternE2eToolbarClick(tab)`. Firefox has no equivalent, because WebDriver
BiDi gives Puppeteer no handle on the background page.

Two driver quirks matter for the spike probes:

- Playwright and Puppeteer both give the page a user gesture whenever they
  evaluate script in it (`userGesture: true` and `userActivation: true`). To
  measure autoplay with no gesture at all, load the page with
  `?lectern-autoprobe=audio`, wait, and only then read the result.
- Both drivers turn third-party storage partitioning off (Playwright disables
  Chromium's `ThirdPartyStoragePartitioning` feature; Puppeteer's Firefox
  profile sets `cookieBehavior` 0). Launch with
  `{ storagePartitioning: true }` to get the shipped behaviour.

## Fixture pages

`startFixtureServer(FIXTURES_DIR)` serves `tests/fixtures/` on 127.0.0.1 and a
free port. Pages load over HTTP, not `file://`, so they behave like real sites.

To add an article, save a self-contained HTML file in
`tests/fixtures/articles/`. Inline the CSS and images, or put them next to the
page, because tests run offline. Open it with
`page.goto(server.url('articles/<name>.html'))`.

## Adding a test

Create `tests/e2e/<feature>.e2e.test.ts`. Copy the `describe.each` pattern in
`smoke.e2e.test.ts` to run the same test in both browsers: start the fixture
server and the browser in `beforeAll`, then close both in `afterAll`. Name
artifacts after the browser, as in `${browserName}-<feature>.png`, so the two
runs don't overwrite each other.
