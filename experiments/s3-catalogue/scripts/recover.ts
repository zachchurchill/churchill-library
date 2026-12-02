import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { validateCatalogue } from '../src/domain.js';

// Operator recovery when invalid current JSON prevents ordinary API validation.
// Explicit bucket + version + current ETag (or --missing) protect against races.
const [versionId, expected] = process.argv.slice(2);
const bucket = process.env.S3_BUCKET;
if (!bucket || !versionId || !expected) throw new Error('Set S3_BUCKET, then use: tsx scripts/recover.ts VERSION_ID CURRENT_QUOTED_ETAG|--missing');
const client = new S3Client({ region: process.env.AWS_REGION ?? 'us-east-1', endpoint: process.env.S3_ENDPOINT, forcePathStyle: Boolean(process.env.S3_ENDPOINT) });
const key = process.env.S3_KEY ?? 'catalogue.json';
const prior = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key, VersionId: versionId }));
const catalogue = validateCatalogue(JSON.parse(await prior.Body!.transformToString()));
catalogue.revision = randomUUID();
await client.send(new PutObjectCommand({
  Bucket: bucket, Key: key, Body: JSON.stringify(catalogue), ContentType: 'application/json', CacheControl: 'no-store',
  ...(expected === '--missing' ? { IfNoneMatch: '*' } : { IfMatch: expected })
}));
console.log('Recovered a validated historical snapshot as a new conditional revision.');
