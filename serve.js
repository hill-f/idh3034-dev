// Zero-dependency static server, because ES modules will not load from file://.
// Usage: node serve.js [port]

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const port = Number(process.argv[2]) || 8080;
const root = process.cwd();
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.md': 'text/markdown; charset=utf-8',
};

createServer(async (req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const path = join(root, normalize(url === '/' ? '/index.html' : url));
  if (!path.startsWith(root)) { res.writeHead(403).end('forbidden'); return; }
  try {
    const body = await readFile(path);
    // No caching: during development a stale script or stylesheet looks exactly
    // like a bug that will not go away no matter what you change.
    res.writeHead(200, {
      'content-type': TYPES[extname(path)] || 'application/octet-stream',
      'cache-control': 'no-store, max-age=0',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
  }
}).listen(port, () => console.log(`exosphere → http://localhost:${port}`));
