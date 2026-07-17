import { resolve as resolveSource, clearCache } from '../lib/sources.js';
import { sendJSON, getQuery } from '../lib/respond.js';

// GET /api/refresh?force=1&target=pci|usb — force re-fetch.
export default async function handler(req, res) {
  try {
    const q = getQuery(req);
    const force = q.get('force') === '1';
    const target = q.get('target');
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
  } catch (err) {
    return sendJSON(res, 500, { ok: false, error: String(err && err.message || err) });
  }
}
