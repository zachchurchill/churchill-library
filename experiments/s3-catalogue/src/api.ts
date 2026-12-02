import { CatalogueService } from './domain.js';
import { CatalogueError } from './ports.js';
import type { VerifyAdmin } from './auth.js';

const BODY_LIMIT = 256 * 1024;
export interface AuditRecord { subject: string; operation: string; status: number }
export interface ApiOptions { service: CatalogueService; verifyAdmin: VerifyAdmin; audit?: (record: AuditRecord) => void }

export function jsonResponse(body: unknown, status = 200, extraHeaders: HeadersInit = {}): Response {
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  new Headers(extraHeaders).forEach((value, name) => headers.set(name, value));
  return new Response(JSON.stringify(body), { status, headers });
}

async function readJson(request: Request): Promise<unknown> {
  if ((request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') throw new CatalogueError(415, 'Use application/json');
  const contentLength = request.headers.get('content-length');
  if (contentLength && Number(contentLength) > BODY_LIMIT) throw new CatalogueError(413, 'Request body is too large');
  const reader = request.body?.getReader();
  if (!reader) throw new CatalogueError(400, 'A JSON request body is required');
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > BODY_LIMIT) { await reader.cancel(); throw new CatalogueError(413, 'Request body is too large'); }
      parts.push(value);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch (error) {
    if (error instanceof CatalogueError) throw error;
    throw new CatalogueError(400, 'The request body must contain valid JSON');
  }
}

function expectedEtag(request: Request): string {
  const etag = request.headers.get('if-match');
  if (!etag || etag === '*' || !/^"[^"\r\n]+"$/.test(etag)) throw new CatalogueError(428, 'Supply the current catalogue ETag in If-Match');
  return etag;
}

export function createApi(options: ApiOptions): (request: Request) => Promise<Response> {
  return async request => {
    let subject: string | undefined;
    const path = new URL(request.url).pathname;
    let response: Response;
    try {
      const principal = await options.verifyAdmin(request.headers.get('authorization'));
      subject = principal.subject;
      if (path === '/api/catalogue' && request.method === 'GET') {
        const snapshot = await options.service.read();
        response = jsonResponse(snapshot, 200, { ETag: snapshot.etag });
      } else if (path === '/api/commands' && request.method === 'POST') {
        const etag = expectedEtag(request);
        const snapshot = await options.service.execute(await readJson(request), etag);
        response = jsonResponse(snapshot, 200, { ETag: snapshot.etag });
      } else if (path === '/api/history' && request.method === 'GET') {
        response = jsonResponse({ versions: await options.service.history() });
      } else if (path === '/api/restore' && request.method === 'POST') {
        const etag = expectedEtag(request);
        const body = await readJson(request);
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !('versionId' in body) || typeof body.versionId !== 'string' || !body.versionId || body.versionId.length > 1024) throw new CatalogueError(400, 'Supply a versionId');
        const snapshot = await options.service.restore(body.versionId, etag);
        response = jsonResponse(snapshot, 200, { ETag: snapshot.etag });
      } else {
        response = jsonResponse({ error: 'Administrative route not found' }, 404);
      }
    } catch (error) {
      if (error instanceof CatalogueError) response = jsonResponse({ error: error.message }, error.status, error.status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {});
      else response = jsonResponse({ error: 'The catalogue operation could not be completed' }, 500);
    }
    // Audit identity comes from verified claims. Never log token, body, or errors
    // that may include AWS credentials or database connection information.
    if (subject) {
      try { options.audit?.({ subject, operation: `${request.method} ${path}`, status: response.status }); }
      catch { /* Log transport failures must not change the result of a committed write. */ }
    }
    return response;
  };
}
