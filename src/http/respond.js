import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

/*
 * Answering a request: compressed when the client takes it, JSON and CSV,
 * and reading what was sent. Every route module answers through these.
 */

const MAX_BODY = Number(process.env.MAX_UPLOAD_MB || 64) * 1024 * 1024;


/*
 * Compressing the same half-megabyte master list thirty times over, once per
 * handheld at the start of a shift, is nine milliseconds of the whole server
 * stopped each time. Identical bodies compress to identical bytes, so keep the
 * last few keyed by their digest - hashing is an order of magnitude cheaper.
 */
const GZIP_CACHE = new Map();
const GZIP_CACHE_MIN = 64 * 1024;   // below this, compressing is cheaper than remembering
const GZIP_CACHE_MAX = 4 * 1024 * 1024;
const GZIP_CACHE_KEEP = 6;

/* The name under the icon on a phone's home screen: the site's initials and
   "Office" - "Full Harvest Inventory" is "FH Office" - short enough not to be
   cut off. */
/* The link an invite is sent as: this site's own address, as the admin reached it. */
function inviteLink(req, token) {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  return `${proto}://${req.headers.host || 'localhost'}/admin?invite=${encodeURIComponent(token)}`;
}

function officeShortName(name) {
  const words = String(name || '').replace(/\s+inventory$/i, '').split(/\s+/).filter(Boolean);
  const initials = words.map((w) => w[0].toUpperCase()).join('').slice(0, 3);
  return initials ? `${initials} Office` : 'Office';
}

export function gzipMaybeCached(payload) {
  if (payload.length < GZIP_CACHE_MIN || payload.length > GZIP_CACHE_MAX) return gzipSync(payload);
  const key = createHash('sha1').update(payload).digest('base64');
  const hit = GZIP_CACHE.get(key);
  if (hit) return hit;
  const gz = gzipSync(payload);
  GZIP_CACHE.set(key, gz);
  while (GZIP_CACHE.size > GZIP_CACHE_KEEP) GZIP_CACHE.delete(GZIP_CACHE.keys().next().value);
  return gz;
}

export function send(req, res, status, body, headers = {}) {
  let payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const h = { 'cache-control': 'no-store', ...headers };
  const accepts = String(req.headers['accept-encoding'] || '').includes('gzip');
  if (accepts && payload.length > 1024 && !h['content-encoding']) {
    payload = gzipMaybeCached(payload);
    h['content-encoding'] = 'gzip';
  }
  h['content-length'] = payload.length;
  res.writeHead(status, h);
  res.end(req.method === 'HEAD' ? undefined : payload);
}

export const sendJson = (req, res, status, obj) =>
  send(req, res, status, JSON.stringify(obj), { 'content-type': 'application/json; charset=utf-8' });

export const sendCsv = (req, res, filename, csv) =>
  send(req, res, 200, csv, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="${filename}"`,
  });

export function readBody(req) {
  return new Promise((res2, rej) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        rej(Object.assign(new Error('payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => res2(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rej);
  });
}

export async function readJson(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('invalid JSON body'), { status: 400 });
  }
}

export const httpError = (status, message) => Object.assign(new Error(message), { status });
