import { resolve as resolveSource } from '../lib/sources.js';
import { sendText, sendJSON, idsHeaders } from '../lib/respond.js';

// GET /api/usb — latest USB .ids (network first, bundled local fallback).
export default async function handler(req, res) {
  try {
    const entry = await resolveSource('usb');
    if (!entry.content) {
      return sendJSON(res, 503, { ok: false, error: entry.error, source: entry.source });
    }
    return sendText(res, 200, entry.content, idsHeaders(entry));
  } catch (err) {
    return sendJSON(res, 500, { ok: false, error: String(err && err.message || err) });
  }
}
