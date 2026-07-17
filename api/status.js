import { cacheStatus } from '../lib/sources.js';
import { sendJSON } from '../lib/respond.js';

// GET /api/status — current cache/source status.
export default function handler(_req, res) {
  return sendJSON(res, 200, { ok: true, cache: cacheStatus() });
}
