import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { authConfigFromEnvironment, createAdminVerifier } from './auth.js';
import { createApi, jsonResponse } from './api.js';
import { CatalogueService } from './domain.js';
import { S3Repository } from './adapters/s3.js';
import { PostgresRepository } from './adapters/postgres.js';
import type { CatalogueRepository } from './ports.js';

export function repositoryFromEnvironment(env: NodeJS.ProcessEnv = process.env): CatalogueRepository {
  if (env.CATALOG_STORE === 'postgres') {
    if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required for PostgreSQL');
    return new PostgresRepository({ connectionString: env.DATABASE_URL });
  }
  if (env.CATALOG_STORE !== 's3' || !env.S3_BUCKET) throw new Error('Set CATALOG_STORE=s3 with S3_BUCKET, or postgres with DATABASE_URL');
  return new S3Repository({ bucket: env.S3_BUCKET, key: env.S3_KEY ?? 'catalogue.json', endpoint: env.S3_ENDPOINT, region: env.AWS_REGION ?? 'us-east-1' });
}

export async function startServer(env: NodeJS.ProcessEnv = process.env) {
  if (env.AWS_LAMBDA_FUNCTION_NAME) throw new Error('Use the native Lambda handler in AWS');
  const auth = authConfigFromEnvironment(env);
  const repository = repositoryFromEnvironment(env);
  const service = new CatalogueService(repository);
  const api = createApi({ service, verifyAdmin: createAdminVerifier(auth), audit: record => console.info(JSON.stringify({ event: 'catalogue_admin', ...record })) });
  const staticRoot = resolve(env.STATIC_DIR ?? 'dist/web');
  const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.woff2': 'font/woff2' };
  const server = createServer(async (message: IncomingMessage, outgoing: ServerResponse) => {
    try {
      const method = message.method ?? 'GET';
      const url = new URL(message.url ?? '/', 'http://localhost');
      const headers = new Headers();
      for (const [name, value] of Object.entries(message.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(',') : value);
      let response: Response;
      if (url.pathname.startsWith('/api/')) {
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of message) {
          bytes += chunk.length;
          if (bytes > 256 * 1024) break;
          chunks.push(Buffer.from(chunk));
        }
        if (bytes > 256 * 1024) response = jsonResponse({ error: 'Request body is too large' }, 413);
        else response = await api(new Request(url, { method, headers, ...(['GET', 'HEAD'].includes(method) ? {} : { body: Buffer.concat(chunks) }) }));
      } else if (url.pathname === '/health' && method === 'GET') {
        response = jsonResponse({ status: 'ok' });
      } else if (url.pathname === '/catalogue.json' && method === 'GET') {
        const snapshot = await service.read();
        response = jsonResponse(snapshot.catalogue, 200, { ETag: snapshot.etag });
      } else if (url.pathname === '/config.json' && method === 'GET') {
        response = jsonResponse({ apiBaseUrl: '', auth: { ...auth, jwksUrl: undefined, authorizationEndpoint: env.AUTH_AUTHORIZATION_ENDPOINT ?? `${auth.issuer}/oauth2/authorize`, tokenEndpoint: env.AUTH_TOKEN_ENDPOINT ?? `${auth.issuer}/oauth2/token` } });
      } else if (method === 'GET' || method === 'HEAD') {
        const relative = url.pathname === '/' || url.pathname === '/admin/callback' ? 'index.html' : decodeURIComponent(url.pathname).slice(1);
        const target = resolve(staticRoot, relative);
        if (!target.startsWith(`${staticRoot}${sep}`) || !types[extname(target)]) response = jsonResponse({ error: 'Not found' }, 404);
        else {
          try {
            const data = await readFile(target);
            response = new Response(method === 'HEAD' ? null : data, { headers: { 'Content-Type': types[extname(target)], 'Cache-Control': 'no-store' } });
          } catch { response = jsonResponse({ error: 'Not found' }, 404); }
        }
      } else response = jsonResponse({ error: 'Not found' }, 404);
      outgoing.writeHead(response.status, { ...Object.fromEntries(response.headers), 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      outgoing.end(JSON.stringify({ error: 'The request could not be completed' }));
    }
  });
  server.listen(Number(env.PORT ?? 3000), env.LOCAL_BIND_HOST ?? '127.0.0.1', () => console.info(`Catalogue experiment listening on port ${env.PORT ?? 3000} (${env.CATALOG_STORE})`));
  const shutdown = () => server.close(() => { void repository.close?.(); });
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await startServer();
