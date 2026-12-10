import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHROME_BUILD, CHROME_E2E_BUILD, FIREFOX_BUILD, FIREFOX_E2E_BUILD } from './support/paths';

async function readManifest(dir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'));
}

const PRODUCTION_BUILDS = { chrome: CHROME_BUILD, firefox: FIREFOX_BUILD };
const E2E_BUILDS = { chrome: CHROME_E2E_BUILD, firefox: FIREFOX_E2E_BUILD };

describe.each(Object.entries(PRODUCTION_BUILDS))('%s production manifest', (browser, dir) => {
  it('injects on demand only, with no test hooks or host access', async () => {
    const manifest = await readManifest(dir);

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toEqual(['activeTab', 'scripting', 'storage']);
    expect(manifest).not.toHaveProperty('content_scripts');
    expect(manifest).not.toHaveProperty('host_permissions');
    // Provider hosts are optional and requested at runtime (architecture.md §8).
    expect(manifest.optional_host_permissions).toEqual(['https://api.elevenlabs.io/*']);
    expect(manifest).toHaveProperty('action');
  });

  it('leaves the e2e hooks and spike probes out of the bundles', async () => {
    const content = await readFile(path.join(dir, 'content-scripts/content.js'), 'utf8');
    const chunks = path.join(dir, 'chunks');
    const player = (await readdir(chunks)).filter((f) => f.startsWith('player-'));
    const playerCode = await Promise.all(player.map((f) => readFile(path.join(chunks, f), 'utf8')));

    const background = await readFile(path.join(dir, 'background.js'), 'utf8');

    expect(player).toHaveLength(1);
    for (const code of [content, ...playerCode]) {
      expect(code).not.toContain('lectern-e2e');
      expect(code).not.toContain('lectern-autoprobe');
    }
    expect(background).not.toContain('lecternE2eToolbarClick');
  });

  it('ships the content script file that the background injects', async () => {
    // Keep in sync with CONTENT_SCRIPT_FILE in src/entrypoints/background.ts.
    const script = await readFile(path.join(dir, 'content-scripts/content.js'), 'utf8');
    const background = await readFile(path.join(dir, 'background.js'), 'utf8');

    expect(script).toContain('data-lectern-ready');
    expect(background).toContain('/content-scripts/content.js');
  });

  it('exposes player.html as a web-accessible resource', async () => {
    const manifest = await readManifest(dir);

    expect(manifest.web_accessible_resources).toEqual([
      {
        resources: ['player.html'],
        matches: ['<all_urls>'],
        ...(browser === 'chrome' ? { use_dynamic_url: true } : {}),
      },
    ]);
  });
});

describe('firefox production manifest', () => {
  it('pins the gecko id and a Firefox version with CSS.highlights', async () => {
    const manifest = await readManifest(FIREFOX_BUILD);

    expect(manifest.browser_specific_settings).toMatchObject({
      gecko: { id: 'lectern@0xnandagopan.github.io', strict_min_version: '140.0' },
    });
  });
});

describe.each(Object.entries(E2E_BUILDS))('%s e2e manifest', (_browser, dir) => {
  it('declares the content script for the local fixture server only', async () => {
    const manifest = await readManifest(dir);
    const fixtureHosts = ['http://127.0.0.1/*', 'http://localhost/*'];

    expect(manifest.content_scripts).toEqual([
      {
        matches: fixtureHosts,
        js: ['content-scripts/content.js'],
        run_at: 'document_idle',
      },
    ]);
    // Stands in for activeTab, which needs a toolbar click.
    expect(manifest.host_permissions).toEqual(fixtureHosts);
  });
});
