import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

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
const FETCH_TIMEOUT = 15000;

const SOURCES = {
  pci: { url: 'https://pci-ids.ucw.cz/v2.2/pci.ids', fallback: join(IDS_DIR, 'pci.ids') },
  usb: { url: 'https://linux-usb.org/usb.ids', fallback: join(IDS_DIR, 'usb.ids') },
};

// In-memory cache: key -> { content, timestamp, version, date, source, error }
const cache = new Map();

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

// Extract Version / Date from .ids header comments.
function extractMeta(text) {
  const meta = {};
  const head = text.slice(0, 2000);
  const v = head.match(/^#\s*Version:\s*(.+)$/im);
  const d = head.match(/^#\s*Date:\s*(.+)$/im);
  if (v) meta.version = v[1].trim();
  if (d) meta.date = d[1].trim();
  return meta;
}

// Fetch upstream text with timeout; returns string or throws.
// Wrapped so any internal error (TLS, decompression, WASM, abort) becomes a
// normal rejection that the caller can catch and fall back from.
async function fetchUpstream(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'ids-viewer/1.0 (+https://github.com/local)', 'Accept-Encoding': 'identity' },
      redirect: 'follow',
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const text = await resp.text();
    if (!text || text.length < 100) throw new Error('Empty or too-short response');
    return text;
  } finally {
    clearTimeout(timer);
  }
}

// Race any promise against a timeout so a misbehaving fetch can't hang the
// request indefinitely; converts all failures into a rejected promise.
function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ]);
}

async function readLocal(path) {
  return readFile(path, 'utf8');
}

// Resolve a data source: network-first, local fallback. Updates cache.
async function resolve(key, { force = false } = {}) {
  const cfg = SOURCES[key];
  if (!cfg) throw new Error(`Unknown source: ${key}`);
  const cached = cache.get(key);
  if (!force && cached) return cached;

  const meta = { key, url: cfg.url, fetchedAt: new Date().toISOString() };
  try {
    const content = await withTimeout(fetchUpstream(cfg.url), FETCH_TIMEOUT + 2000, `fetch ${key}`);
    const m = extractMeta(content);
    const entry = { content, timestamp: Date.now(), ...m, source: 'network', error: null };
    cache.set(key, entry);
    return entry;
  } catch (err) {
    // Fall back to local file
    try {
      const content = await readLocal(cfg.fallback);
      const m = extractMeta(content);
      const entry = {
        content,
        timestamp: Date.now(),
        ...m,
        source: 'local',
        error: `Network fetch failed (${err.message}); using bundled local data.`,
      };
      cache.set(key, entry);
      return entry;
    } catch (fsErr) {
      const entry = {
        content: '',
        timestamp: Date.now(),
        source: 'error',
        error: `Network failed (${err.message}) and local fallback failed (${fsErr.message}).`,
      };
      cache.set(key, entry);
      return entry;
    }
  }
}

async function handleApi(req, res, pathname, search) {
  if (pathname === '/api/pci' || pathname === '/api/usb') {
    const key = pathname === '/api/pci' ? 'pci' : 'usb';
    const entry = await resolve(key);
    if (!entry.content) {
      return sendJSON(res, 503, { ok: false, error: entry.error, source: entry.source });
    }
    return send(res, 200, entry.content, {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Ids-Source': entry.source,
      'X-Ids-Version': entry.version || '',
      'X-Ids-Date': entry.date || '',
      'X-Ids-Fetched-At': new Date(entry.timestamp).toISOString(),
      'X-Ids-Warning': entry.error || '',
    });
  }

  if (pathname === '/api/refresh') {
    const force = search.get('force') === '1';
    const targets = search.get('target'); // 'pci' | 'usb' | undefined (both)
    let keys = ['pci', 'usb'];
    if (targets === 'pci' || targets === 'usb') keys = [targets];
    if (force) keys.forEach((k) => cache.delete(k));
    const results = {};
    for (const k of keys) {
      results[k] = await resolve(k, { force: true });
    }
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
    const status = {};
    for (const k of Object.keys(SOURCES)) {
      const e = cache.get(k);
      status[k] = e
        ? { source: e.source, version: e.version || null, date: e.date || null, warning: e.error || null }
        : null;
    }
    return sendJSON(res, 200, { ok: true, cache: status });
  }

  return sendJSON(res, 404, { ok: false, error: `Unknown API path: ${pathname}` });
}

// Static file serving for public/ (and ids/ for direct fallback fetches).
async function handleStatic(req, res, pathname) {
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
  if (!safePath.startsWith(baseDir)) {
    return send(res, 403, 'Forbidden');
  }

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

    if (pathname.startsWith('/api/')) {
      return await handleApi(req, res, pathname, search);
    }
    return await handleStatic(req, res, pathname);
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
