import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createLocalJWKSet, decodeProtectedHeader, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { authConfigFromEnvironment, createAdminVerifier } from '../src/auth.js';
import { CatalogueError } from '../src/ports.js';
import { createLocalIssuer, startLocalIssuer } from '../src/local-issuer.js';

const config = { issuer: 'http://localhost:4001', clientId: 'catalogue-local', scope: 'catalogue/write', adminGroup: 'catalogue-admin' };
const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
const verify = createAdminVerifier(config, createLocalJWKSet({ keys: [jwk] }));
async function token(overrides: Record<string, unknown> = {}, signingKey = privateKey) {
  return new SignJWT({ sub: 'administrator', token_use: 'access', client_id: config.clientId, scope: config.scope, 'cognito:groups': [config.adminGroup], iss: config.issuer, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600, ...overrides }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).sign(signingKey);
}
const status = (expected: number) => (error: unknown) => error instanceof CatalogueError && error.status === expected;

test('authentication accepts only verified access tokens for this client and administrator group', async () => {
  assert.deepEqual(await verify(`Bearer ${await token()}`), { subject: 'administrator' });
  await assert.rejects(verify(null), status(401));
  await assert.rejects(verify('Bearer not-a-jwt'), status(401));
  for (const claims of [{ exp: 1 }, { iat: Math.floor(Date.now() / 1000) + 600 }, { iss: 'https://attacker.invalid' }, { client_id: 'other-client' }, { aud: 'other-api' }, { token_use: 'id' }, { sub: '' }]) {
    await assert.rejects(verify(`Bearer ${await token(claims)}`), status(401));
  }
  const other = await generateKeyPair('RS256');
  await assert.rejects(verify(`Bearer ${await token({}, other.privateKey)}`), status(401));
  await assert.rejects(verify(`Bearer ${await token({ 'cognito:groups': ['reader'] })}`), status(403));
  await assert.rejects(verify(`Bearer ${await token({ scope: 'openid' })}`), status(403));
});

test('production configuration cannot enable a local issuer or a JWKS override', () => {
  const production = { AUTH_ISSUER: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_pool', AUTH_CLIENT_ID: 'client', AWS_LAMBDA_FUNCTION_NAME: 'catalogue' };
  assert.equal(authConfigFromEnvironment(production).clientId, 'client');
  assert.throws(() => authConfigFromEnvironment({ ...production, LOCAL_AUTH: 'true' }), /Local authentication/);
  assert.throws(() => authConfigFromEnvironment({ ...production, AUTH_JWKS_URL: 'http://identity:4001/keys' }), /Production authentication/);
  assert.throws(() => authConfigFromEnvironment({ ...production, AUTH_ISSUER: 'http://localhost:4001' }), /Production authentication/);
  assert.throws(() => authConfigFromEnvironment({ AUTH_ISSUER: config.issuer, AUTH_CLIENT_ID: config.clientId, LOCAL_AUTH: 'true', NODE_ENV: 'production' }), /Local authentication/);
  assert.throws(() => authConfigFromEnvironment({}), /required/);
});

test('local identity provider enforces credentials, PKCE, redirect allowlist and single-use codes', async t => {
  const redirect = 'http://localhost:3000/';
  const issuerOptions = { ...config, redirects: [redirect], username: 'admin', password: 'catalogue-local-only' };
  let issuer = await createLocalIssuer(issuerOptions);
  const verifier = randomBytes(32).toString('base64url');
  const auth = new URLSearchParams({ response_type: 'code', client_id: config.clientId, redirect_uri: redirect, scope: `openid ${config.scope}`, state: 'client-state', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') });
  const get = () => issuer(new Request(`${config.issuer}/oauth2/authorize?${auth}`));
  assert.equal((await get()).status, 200);
  const badRedirect = new URLSearchParams(auth); badRedirect.set('redirect_uri', 'https://attacker.invalid/');
  assert.equal((await issuer(new Request(`${config.issuer}/oauth2/authorize?${badRedirect}`))).status, 400);
  const login = async (password: string) => {
    const form = new URLSearchParams(auth); form.set('username', 'admin'); form.set('password', password);
    return issuer(new Request(`${config.issuer}/oauth2/authorize`, { method: 'POST', body: form }));
  };
  assert.equal((await login('wrong')).status, 401);
  const signedIn = await login('catalogue-local-only');
  assert.equal(signedIn.status, 303);
  const location = new URL(signedIn.headers.get('location')!);
  assert.equal(location.searchParams.get('state'), 'client-state');
  const exchange = async (code: string, suppliedVerifier: string) => issuer(new Request(`${config.issuer}/oauth2/token`, {
    method: 'POST', headers: { Origin: 'http://localhost:3000' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: config.clientId, redirect_uri: redirect, code, code_verifier: suppliedVerifier })
  }));
  const code = location.searchParams.get('code')!;
  const exchanged = await exchange(code, verifier);
  assert.equal(exchanged.status, 200);
  const body = await exchanged.json() as { access_token: string };
  const keys = await (await issuer(new Request(`${config.issuer}/.well-known/jwks.json`))).json();
  const verifyLocal = createAdminVerifier(config, createLocalJWKSet(keys));
  assert.deepEqual(await verifyLocal(`Bearer ${body.access_token}`), { subject: 'local-admin' });
  assert.equal((await exchange(code, verifier)).status, 400);
  const secondCode = new URL((await login('catalogue-local-only')).headers.get('location')!).searchParams.get('code')!;
  assert.equal((await exchange(secondCode, randomBytes(32).toString('base64url'))).status, 400);
  assert.equal((await exchange(secondCode, verifier)).status, 400);

  await t.test('the running verifier accepts new tokens immediately after an issuer restart', async test => {
    test.mock.method(globalThis, 'fetch', (input: string | URL | Request, options?: RequestInit) => issuer(new Request(input, options)));
    const verifyRemote = createAdminVerifier(authConfigFromEnvironment({
      AUTH_ISSUER: config.issuer, AUTH_CLIENT_ID: config.clientId, LOCAL_AUTH: 'true'
    }));
    assert.deepEqual(await verifyRemote(`Bearer ${body.access_token}`), { subject: 'local-admin' });

    issuer = await createLocalIssuer(issuerOptions);
    await assert.rejects(verifyRemote(`Bearer ${body.access_token}`), status(401));
    const signedInAgain = await login(issuerOptions.password);
    const newCode = new URL(signedInAgain.headers.get('location')!).searchParams.get('code')!;
    const exchangedAgain = await exchange(newCode, verifier);
    assert.equal(exchangedAgain.status, 200);
    const { access_token: newToken } = await exchangedAgain.json() as { access_token: string };
    assert.notEqual(decodeProtectedHeader(body.access_token).kid, decodeProtectedHeader(newToken).kid);
    assert.deepEqual(await verifyRemote(`Bearer ${newToken}`), { subject: 'local-admin' });
  });
});

test('local issuer refuses to start in Lambda or production', async () => {
  await assert.rejects(startLocalIssuer({ LOCAL_AUTH: 'true', AWS_LAMBDA_FUNCTION_NAME: 'app' }), /cannot run in production/);
  await assert.rejects(startLocalIssuer({ LOCAL_AUTH: 'true', NODE_ENV: 'production' }), /cannot run in production/);
});
