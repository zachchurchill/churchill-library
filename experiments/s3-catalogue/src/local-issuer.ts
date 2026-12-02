import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { generateKeyPair, exportJWK, calculateJwkThumbprint, SignJWT } from 'jose';
import { pathToFileURL } from 'node:url';

interface IssuerOptions {
  issuer: string;
  clientId: string;
  redirects: string[];
  username: string;
  password: string;
  scope?: string;
  group?: string;
}
interface Authorization { redirectUri: string; state: string; challenge: string; clientId: string }
interface Code extends Authorization { expires: number }
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const equal = (left: string, right: string) => timingSafeEqual(createHash('sha256').update(left).digest(), createHash('sha256').update(right).digest());

export async function createLocalIssuer(options: IssuerOptions) {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const publicJwk = await exportJWK(publicKey);
  const jwk = { ...publicJwk, kid: await calculateJwkThumbprint(publicJwk), use: 'sig', alg: 'RS256' };
  const codes = new Map<string, Code>();
  const scope = options.scope ?? 'catalogue/write';
  const group = options.group ?? 'catalogue-admin';
  const allowedOrigins = new Set(options.redirects.map(uri => new URL(uri).origin));
  const parseAuthorization = (params: URLSearchParams): Authorization | null => {
    const redirectUri = params.get('redirect_uri') ?? '';
    const state = params.get('state') ?? '';
    const challenge = params.get('code_challenge') ?? '';
    const clientId = params.get('client_id') ?? '';
    if (params.get('response_type') !== 'code' || clientId !== options.clientId || !options.redirects.includes(redirectUri) || !state || state.length > 512 || params.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return null;
    if (!(params.get('scope') ?? '').split(' ').includes(scope)) return null;
    return { redirectUri, state, challenge, clientId };
  };
  const login = (params: URLSearchParams, error = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Local catalogue sign in</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>Local catalogue sign in</h1><p>Development identity provider. These credentials are local fixtures.</p>${error ? `<p role="alert">${escapeHtml(error)}</p>` : ''}<form action="${escapeHtml(options.issuer)}/oauth2/authorize" method="post">${['response_type', 'client_id', 'redirect_uri', 'scope', 'state', 'code_challenge', 'code_challenge_method'].map(name => `<input type="hidden" name="${name}" value="${escapeHtml(params.get(name) ?? '')}">`).join('')}<p><label>Username <input name="username" autocomplete="username" required></label></p><p><label>Password <input name="password" type="password" autocomplete="current-password" required></label></p><button type="submit">Sign in</button></form></main></body></html>`;

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    const cors: Record<string, string> = origin && allowedOrigins.has(origin) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors } });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' } });
    if (url.pathname === '/.well-known/openid-configuration' && request.method === 'GET') return json({ issuer: options.issuer, authorization_endpoint: `${options.issuer}/oauth2/authorize`, token_endpoint: `${options.issuer}/oauth2/token`, jwks_uri: `${options.issuer}/.well-known/jwks.json`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] });
    if (url.pathname === '/.well-known/jwks.json' && request.method === 'GET') return json({ keys: [jwk] });
    if (url.pathname === '/oauth2/authorize' && ['GET', 'POST'].includes(request.method)) {
      const params = request.method === 'POST' ? new URLSearchParams(await request.text()) : url.searchParams;
      const auth = parseAuthorization(params);
      if (!auth) return json({ error: 'invalid_request' }, 400);
      if (request.method === 'GET') return new Response(login(params), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': `default-src 'none'; form-action 'self' ${new URL(options.issuer).origin} ${[...allowedOrigins].join(' ')}; base-uri 'none'; frame-ancestors 'none'` } });
      if (!equal(params.get('username') ?? '', options.username) || !equal(params.get('password') ?? '', options.password)) return new Response(login(params, 'Invalid local credentials'), { status: 401, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
      for (const [code, value] of codes) if (value.expires < Date.now()) codes.delete(code);
      if (codes.size >= 1000) return json({ error: 'temporarily_unavailable' }, 503);
      const code = randomBytes(32).toString('base64url');
      codes.set(code, { ...auth, expires: Date.now() + 60_000 });
      const target = new URL(auth.redirectUri);
      target.searchParams.set('code', code);
      target.searchParams.set('state', auth.state);
      return new Response(null, { status: 303, headers: { Location: target.toString(), 'Cache-Control': 'no-store' } });
    }
    if (url.pathname === '/oauth2/token' && request.method === 'POST') {
      if (origin && !allowedOrigins.has(origin)) return json({ error: 'invalid_request' }, 400);
      const params = new URLSearchParams(await request.text());
      const code = params.get('code') ?? '';
      const auth = codes.get(code);
      codes.delete(code); // Every exchange attempt consumes the code.
      const verifier = params.get('code_verifier') ?? '';
      if (params.get('grant_type') !== 'authorization_code' || !auth || auth.expires < Date.now() || params.get('client_id') !== auth.clientId || params.get('redirect_uri') !== auth.redirectUri || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || createHash('sha256').update(verifier).digest('base64url') !== auth.challenge) return json({ error: 'invalid_grant' }, 400);
      const accessToken = await new SignJWT({ token_use: 'access', client_id: options.clientId, scope, 'cognito:groups': [group] })
        .setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setSubject('local-admin').setIssuer(options.issuer).setAudience(options.clientId).setIssuedAt().setExpirationTime('15m').sign(privateKey);
      return json({ access_token: accessToken, token_type: 'Bearer', expires_in: 900, scope });
    }
    return json({ error: 'not_found' }, 404);
  };
}

async function requestFromNode(message: IncomingMessage, origin: string): Promise<Request> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of message) {
    size += chunk.length;
    if (size > 16_384) throw new Error('Request too large');
    chunks.push(Buffer.from(chunk));
  }
  const headers = new Headers();
  for (const [key, value] of Object.entries(message.headers)) if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(',') : value);
  return new Request(new URL(message.url ?? '/', origin), { method: message.method, headers, ...(['GET', 'HEAD'].includes(message.method ?? 'GET') ? {} : { body: Buffer.concat(chunks) }) });
}

export async function startLocalIssuer(env: NodeJS.ProcessEnv = process.env) {
  if (env.LOCAL_AUTH !== 'true' || env.AWS_LAMBDA_FUNCTION_NAME || env.NODE_ENV === 'production') throw new Error('The local identity issuer requires explicit development configuration and cannot run in production');
  const issuer = env.AUTH_ISSUER ?? 'http://localhost:4001';
  const issuerUrl = new URL(issuer);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(issuerUrl.hostname) || issuerUrl.protocol !== 'http:') throw new Error('Local issuer URL must use a loopback HTTP address');
  const redirects = env.LOCAL_REDIRECT_URIS?.split(',') ?? ['http://localhost:3000/', 'http://127.0.0.1:3000/', 'http://localhost:3000/admin/callback', 'http://127.0.0.1:3000/admin/callback'];
  for (const redirect of redirects) if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(redirect).hostname)) throw new Error('Local redirects must use loopback hosts');
  const handler = await createLocalIssuer({ issuer, clientId: env.AUTH_CLIENT_ID ?? 'catalogue-local', redirects, username: env.LOCAL_ADMIN_USERNAME ?? 'admin', password: env.LOCAL_ADMIN_PASSWORD ?? 'catalogue-local-only', scope: env.AUTH_SCOPE, group: env.AUTH_ADMIN_GROUP });
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    try {
      const result = await handler(await requestFromNode(request, issuer));
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(Buffer.from(await result.arrayBuffer()));
    } catch {
      response.writeHead(400, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: 'invalid_request' }));
    }
  });
  server.listen(Number(env.IDENTITY_PORT ?? issuerUrl.port ?? 4001), env.LOCAL_BIND_HOST ?? '127.0.0.1', () => console.info(`Local development identity provider: ${issuer}`));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await startLocalIssuer();
