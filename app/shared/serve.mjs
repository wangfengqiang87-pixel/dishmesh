// DishMesh demo server factory — one tiny Node http server per origin.
// Serves static files from `root`, JSON APIs from `api` handlers, and /shared/*
// from the build's shared modules (single source of truth for the engines).
// CORS is open on every response (spec §3.3: public files MUST be cross-origin GET-able).
// Demo-grade only: in-memory state, no auth, no persistence.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

const SHARED_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'shared');

export function createServer({ port, root, api = {}, name }) {
  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    const url = new URL(req.url, `http://localhost:${port}`);
    const path = decodeURIComponent(url.pathname);

    // --- JSON API: routes are [method, pattern, handler]; :id captures one segment ---
    const route = Object.entries(api).find(([key]) => {
      const [m, pattern] = key.split(' ');
      if (m !== req.method) return false;
      const re = new RegExp(`^${pattern.replace(/:[^/]+/g, '([^/]+)')}$`);
      return re.test(path);
    });
    if (route) {
      const [key, handler] = route;
      const [, pattern] = key.split(' ');
      const names = [...pattern.matchAll(/:([^/]+)/g)].map((m) => m[1]);
      const re = new RegExp(`^${pattern.replace(/:[^/]+/g, '([^/]+)')}$`);
      const values = path.match(re).slice(1);
      const params = Object.fromEntries(names.map((n, i) => [n, values[i]]));
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', async () => {
        try {
          const parsed = body ? JSON.parse(body) : {};
          const out = await handler({ params, query: url.searchParams, body: parsed, req });
          res.writeHead(out.status || 200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(out.body ?? out));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: e.message }));
        }
      });
      return;
    }

    // --- /shared/* serves the shared engines (promo/dispatch/agentfacts) ---
    let file;
    if (path.startsWith('/shared/')) file = join(SHARED_DIR, path.slice('/shared/'.length));
    else file = join(root, path === '/' ? 'index.html' : path);

    try {
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: `not found: ${path}` }));
    }
  });
  return new Promise((resolve) => {
    server.listen(port, () => { console.log(`[${name}] http://localhost:${port}`); resolve(server); });
  });
}
