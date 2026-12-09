import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

export interface FixtureServer {
  /** Base URL without a trailing slash, e.g. `http://127.0.0.1:41234`. */
  origin: string;
  url(fixturePath: string): string;
  close(): Promise<void>;
}

/**
 * Serves `rootDir` over HTTP on 127.0.0.1 and a free port. Pages load over
 * http:// rather than file:// so content-script matching, CSP and storage
 * behave as they do on real sites.
 */
export async function startFixtureServer(rootDir: string): Promise<FixtureServer> {
  const root = path.resolve(rootDir);

  const server = createServer(async (req, res) => {
    let filePath: string;
    try {
      const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
      filePath = path.resolve(root, `.${decodeURIComponent(pathname)}`);
    } catch {
      // A malformed escape such as `100%.png` gets a 400, not a hung request.
      res.writeHead(400).end();
      return;
    }
    if (!filePath.startsWith(root + path.sep)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(filePath);
      const type = CONTENT_TYPES[path.extname(filePath)] ?? 'application/octet-stream';
      res.writeHead(200, { 'content-type': type }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;

  return {
    origin,
    url: (fixturePath) => `${origin}/${fixturePath.replace(/^\//, '')}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
