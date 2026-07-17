import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolve as resolveSource, cacheStatus, clearCache, SOURCES } from './lib/sources.js';

// Resilience: never let a stray rejection crash the server. Network fetches are
// flaky in some environments (corrupted responses can throw deep in undici), so
// we log and keep serving — per-request handlers still fall back to local data.
process.on('unhandledRejection', (reason) => {
  console.error('[ids-viewer] unhandledRejection (ignored):', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[ids-viewer] uncaughtException (ignored):', err);
});

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC_DIR = join(ROOT, 'public');
const IDS_DIR = join(ROOT, 'ids');
const PORT = process.env.PORT || 3000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ids': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function sendJSON(res, status, obj) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' });
}

function idsHeaders(entry) {
  return {
    'Content-Type': 'text/plain; charset=utf-8',
    'X-Ids-Source': entry.source,
    'X-Ids-Version': entry.version || '',
    'X-Ids-Date': entry.date || '',
    'X-Ids-Fetched-At': new Date(entry.timestamp).toISOString(),
    'X-Ids-Warning': entry.error || '',
  };
}

async function handleApi(res, pathname, search) {
  if (pathname === '/api/pci' || pathname === '/api/usb') {
    const key = pathname === '/api/pci' ? 'pci' : 'usb';
    const entry = await resolveSource(key);
    if (!entry.content) return sendJSON(res, 503, { ok: false, error: entry.error, source: entry.source });
    return send(res, 200, entry.content, idsHeaders(entry));
  }

  if (pathname === '/api/refresh') {
    const force = search.get('force') === '1';
    const target = search.get('target');
    let keys = ['pci', 'usb'];
    if (target === 'pci' || target === 'usb') keys = [target];
    if (force) clearCache(keys);
    const results = {};
    for (const k of keys) results[k] = await resolveSource(k, { force: true });
    return sendJSON(res, 200, {
      ok: true,
      force,
      results: Object.fromEntries(
        Object.entries(results).map(([k, e]) => [
          k,
          { source: e.source, version: e.version || null, date: e.date || null, warning: e.error || null },
        ])
      ),
    });
  }

  if (pathname === '/api/status') {
    return sendJSON(res, 200, { ok: true, cache: cacheStatus() });
  }

  return sendJSON(res, 404, { ok: false, error: `Unknown API path: ${pathname}` });
}

async function handleStatic(res, pathname) {
  let baseDir = PUBLIC_DIR;
  let rel = pathname;
  if (pathname.startsWith('/ids/')) {
    baseDir = IDS_DIR;
    rel = pathname.slice('/ids/'.length);
  } else if (pathname === '/') {
    rel = 'index.html';
  } else if (pathname.startsWith('/')) {
    rel = pathname.slice(1);
  }

  const safePath = normalize(join(baseDir, rel));
  if (!safePath.startsWith(baseDir)) return send(res, 403, 'Forbidden');

  try {
    const s = await stat(safePath);
    if (s.isDirectory()) return send(res, 404, 'Not Found');
    const data = await readFile(safePath);
    const ct = MIME[extname(safePath).toLowerCase()] || 'application/octet-stream';
    return send(res, 200, data, { 'Content-Type': ct });
  } catch {
    return send(res, 404, 'Not Found');
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = u.pathname;
    const search = u.searchParams;

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJSON(res, 405, { ok: false, error: 'Method not allowed' });
    }

    if (pathname.startsWith('/api/')) return await handleApi(res, pathname, search);
    return await handleStatic(res, pathname);
  } catch (err) {
    console.error('[server] unhandled error:', err);
    try {
      sendJSON(res, 500, { ok: false, error: String(err && err.message || err) });
    } catch {
      // connection likely already closed
    }
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[ids-viewer] listening on http://localhost:${PORT}`);
});

process.on('SIGINT', () => {
  console.log('\n[ids-viewer] shutting down');
  server.close(() => process.exit(0));
});
