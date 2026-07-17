// Shared helpers for Vercel Serverless Functions (api/*.js).
// Vercel Node functions use the (req, res) signature where res is a
// ServerResponse (Express-compatible), so we set headers + end the body.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store',
};

export function sendText(res, status, body, headers = {}) {
  res.writeHead(status, { ...CORS, ...headers });
  res.end(body);
}

export function sendJSON(res, status, obj, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...CORS,
    ...headers,
  });
  res.end(JSON.stringify(obj));
}

export function idsHeaders(entry) {
  return {
    'Content-Type': 'text/plain; charset=utf-8',
    'X-Ids-Source': entry.source,
    'X-Ids-Version': entry.version || '',
    'X-Ids-Date': entry.date || '',
    'X-Ids-Fetched-At': new Date(entry.timestamp).toISOString(),
    'X-Ids-Warning': entry.error || '',
  };
}

// Minimal query-string parser from req.url (works without the `url` package).
export function getQuery(req) {
  try {
    const { searchParams } = new URL(req.url, 'http://localhost');
    return searchParams;
  } catch {
    return new URLSearchParams('');
  }
}
