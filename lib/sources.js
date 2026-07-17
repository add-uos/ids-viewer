import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// Shared data-source logic for both the local Node server (server.js) and
// Vercel Serverless Functions (api/*.js). On Vercel, process.cwd() points at
// the project root (/var/task); locally it is the repo root. Either way the
// bundled ids/ folder is reachable.

const IDS_DIR = join(process.cwd(), 'ids');

// Fetch timeout. Lowered a bit so a slow upstream stays within serverless
// execution limits (Vercel Hobby ~10s, Pro up to 60s/300s).
const FETCH_TIMEOUT = Number(process.env.FETCH_TIMEOUT || 12000);

export const SOURCES = {
  pci: { url: 'https://pci-ids.ucw.cz/v2.2/pci.ids', fallback: join(IDS_DIR, 'pci.ids') },
  usb: { url: 'https://linux-usb.org/usb.ids', fallback: join(IDS_DIR, 'usb.ids') },
};

// Module-level cache. Long-lived in local server; per warm instance on Vercel.
const cache = new Map();

// Extract Version / Date from .ids header comments.
export function extractMeta(text) {
  const meta = {};
  const head = text.slice(0, 2000);
  const v = head.match(/^#\s*Version:\s*(.+)$/im);
  const d = head.match(/^#\s*Date:\s*(.+)$/im);
  if (v) meta.version = v[1].trim();
  if (d) meta.date = d[1].trim();
  return meta;
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    ),
  ]);
}

async function fetchUpstream(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'ids-viewer/1.0 (+https://github.com/local)',
        'Accept-Encoding': 'identity',
      },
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

// Resolve a data source: network-first, local fallback. Updates cache.
// Returns: { content, timestamp, version, date, source, error }
export async function resolve(key, { force = false } = {}) {
  const cfg = SOURCES[key];
  if (!cfg) throw new Error(`Unknown source: ${key}`);
  const cached = cache.get(key);
  if (!force && cached) return cached;

  try {
    const content = await withTimeout(fetchUpstream(cfg.url), FETCH_TIMEOUT + 2000, `fetch ${key}`);
    const m = extractMeta(content);
    const entry = { content, timestamp: Date.now(), ...m, source: 'network', error: null };
    cache.set(key, entry);
    return entry;
  } catch (err) {
    try {
      const content = await readFile(cfg.fallback, 'utf8');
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

export function cacheStatus() {
  const status = {};
  for (const k of Object.keys(SOURCES)) {
    const e = cache.get(k);
    status[k] = e
      ? { source: e.source, version: e.version || null, date: e.date || null, warning: e.error || null }
      : null;
  }
  return status;
}

export function clearCache(keys) {
  (keys || Object.keys(SOURCES)).forEach((k) => cache.delete(k));
}
