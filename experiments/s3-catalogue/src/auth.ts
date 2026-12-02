import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey, type JWTPayload } from 'jose';
import { CatalogueError } from './ports.js';

export interface AuthConfig {
  issuer: string;
  clientId: string;
  scope: string;
  adminGroup: string;
  local?: boolean;
  jwksUrl?: string;
}
export interface Principal { subject: string }
export type VerifyAdmin = (authorization: string | null) => Promise<Principal>;

export function authConfigFromEnvironment(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const issuer = env.AUTH_ISSUER;
  const clientId = env.AUTH_CLIENT_ID;
  if (!issuer || !clientId) throw new Error('AUTH_ISSUER and AUTH_CLIENT_ID are required');
  const local = env.LOCAL_AUTH === 'true';
  if (local && (env.AWS_LAMBDA_FUNCTION_NAME || env.NODE_ENV === 'production')) {
    throw new Error('Local authentication is prohibited in production');
  }
  if (!local && (!/^https:\/\/cognito-idp\.[a-z0-9-]+\.amazonaws\.com\/[A-Za-z0-9_-]+$/.test(issuer) || env.AUTH_JWKS_URL)) {
    throw new Error('Production authentication must use Cognito and its issuer JWKS');
  }
  return {
    issuer: issuer.replace(/\/$/, ''), clientId,
    scope: env.AUTH_SCOPE ?? 'catalogue/write', adminGroup: env.AUTH_ADMIN_GROUP ?? 'catalogue-admin',
    ...(local ? { local, jwksUrl: env.AUTH_JWKS_URL } : {})
  };
}

export function createAdminVerifier(config: AuthConfig, verificationKey?: JWTVerifyGetKey): VerifyAdmin {
  // The local issuer generates a new key on every restart.
  const key = verificationKey ?? createRemoteJWKSet(
    new URL(config.jwksUrl ?? `${config.issuer}/.well-known/jwks.json`),
    config.local ? { cacheMaxAge: 0, cooldownDuration: 0 } : undefined
  );
  return async authorization => {
    const match = authorization?.match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i);
    if (!match) throw new CatalogueError(401, 'A valid access token is required');
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(match[1], key, {
        issuer: config.issuer, algorithms: ['RS256'], requiredClaims: ['sub', 'exp', 'iat'], clockTolerance: 5
      }));
      // Cognito access tokens normally carry client_id, and may also carry aud
      // when resource binding is used. This app requires its configured client.
      if (payload.client_id !== config.clientId || payload.token_use !== 'access' || typeof payload.sub !== 'string' || !payload.sub) throw new Error('Invalid access token');
      if (typeof payload.iat !== 'number' || payload.iat > Math.floor(Date.now() / 1000) + 5) throw new Error('Invalid issued-at claim');
      if (payload.aud !== undefined && !(Array.isArray(payload.aud) ? payload.aud.includes(config.clientId) : payload.aud === config.clientId)) throw new Error('Wrong audience');
    } catch {
      throw new CatalogueError(401, 'A valid access token is required');
    }
    const scopes = typeof payload.scope === 'string' ? payload.scope.split(' ') : [];
    const groups = payload['cognito:groups'];
    if (!scopes.includes(config.scope) || !Array.isArray(groups) || !groups.includes(config.adminGroup)) {
      throw new CatalogueError(403, 'Catalogue administrator permission is required');
    }
    return { subject: payload.sub! };
  };
}
