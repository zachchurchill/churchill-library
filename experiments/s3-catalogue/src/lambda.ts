import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { authConfigFromEnvironment, createAdminVerifier } from './auth.js';
import { createApi } from './api.js';
import { CatalogueService } from './domain.js';
import { S3Repository } from './adapters/s3.js';

let api: ReturnType<typeof createApi> | undefined;
export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  if (!api) {
    const config = authConfigFromEnvironment();
    if (process.env.CATALOG_STORE !== 's3' || !process.env.S3_BUCKET) throw new Error('Lambda requires the S3 catalogue configuration');
    if (process.env.S3_ENDPOINT) throw new Error('Custom S3 endpoints are prohibited in Lambda');
    api = createApi({
      service: new CatalogueService(new S3Repository({ bucket: process.env.S3_BUCKET, key: process.env.S3_KEY ?? 'catalogue.json', region: process.env.AWS_REGION })),
      verifyAdmin: createAdminVerifier(config), audit: record => console.info(JSON.stringify({ event: 'catalogue_admin', ...record }))
    });
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(event.headers)) if (value !== undefined) headers.set(name, value);
  const method = event.requestContext.http.method;
  const url = `https://${event.requestContext.domainName}${event.rawPath}${event.rawQueryString ? `?${event.rawQueryString}` : ''}`;
  const body = event.body === undefined ? undefined : Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8');
  const request = new Request(url, { method, headers, ...(method !== 'GET' && method !== 'HEAD' && body ? { body } : {}) });
  const response = await api(request);
  return { statusCode: response.status, headers: Object.fromEntries(response.headers), body: await response.text(), isBase64Encoded: false };
}
