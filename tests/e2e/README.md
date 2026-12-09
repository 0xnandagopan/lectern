# Browser tests

`npm run test:e2e` builds the extension four times (production and e2e, for
Chrome and Firefox) and then runs every `tests/e2e/**/*.e2e.test.ts` file with
Vitest in Node. It exits non-zero if any test fails.

```sh
source ~/.config/lectern/headless-env.sh   # on the shared dev VM
npm run test:e2e
```

Screenshots and console logs land in `.artifacts/e2e/`, which git ignores.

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
(`goto`, `waitForSelector`, `evaluate`, `screenshot`). `evaluate` runs in the
page's main world. It can't see content-script variables, so the content script
reports its state through attributes on `<html>`.

## How tests inject the content script

In the real extension the background injects the content script when the user
clicks the toolbar button. Headless browsers have no toolbar to click.

`npm run build:e2e` runs WXT with `--mode e2e` and writes a separate build to
`.output/chrome-mv3-e2e` and `.output/firefox-mv3-e2e`. In that mode
`wxt.config.ts` adds one manifest entry:

```json
"content_scripts": [{
  "matches": ["http://127.0.0.1/*"],
  "js": ["content-scripts/content.js"],
  "run_at": "document_idle"
}]
```

Match patterns ignore the port, so the script runs on every page the fixture
server serves and nowhere else. The production builds never get this entry.
`manifest.e2e.test.ts` checks both production manifests for it, and for any
host permissions, on every run.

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
