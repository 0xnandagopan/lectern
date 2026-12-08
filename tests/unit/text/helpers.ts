import { readFileSync } from 'node:fs';
import path from 'node:path';

// happy-dom replaces the global URL, so resolve from the project root, where Vitest runs.
const FIXTURES = path.resolve('tests/fixtures/articles');

/** Replaces the test document with `html` (a full page). */
export function loadPage(html: string): Document {
  document.open();
  document.write(html);
  document.close();
  return document;
}

export function loadFixture(name: string): Document {
  return loadPage(readFileSync(path.join(FIXTURES, `${name}.html`), 'utf8'));
}

/** Replaces the body only, for small rule tests. */
export function loadBody(html: string, lang = 'en'): Document {
  document.documentElement.setAttribute('lang', lang);
  document.body.innerHTML = html;
  return document;
}

/** Collapses whitespace runs, for readable assertions. */
export function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
