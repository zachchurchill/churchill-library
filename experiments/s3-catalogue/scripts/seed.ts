import { readFile } from 'node:fs/promises';
import { validateCatalogue } from '../src/domain.js';
import { S3Repository } from '../src/adapters/s3.js';
import { PostgresRepository } from '../src/adapters/postgres.js';
import { ConflictError, type CatalogueRepository } from '../src/ports.js';

const source = process.argv[2] ?? 'fixtures/catalogue.json';
const catalogue = validateCatalogue(JSON.parse(await readFile(source, 'utf8')));
let repository: CatalogueRepository;
if (process.env.CATALOG_STORE === 'postgres') {
  repository = new PostgresRepository({ connectionString: process.env.DATABASE_URL ?? 'postgres://catalogue:catalogue@127.0.0.1:55432/catalogue' });
} else {
  const { S3Client, CreateBucketCommand, PutBucketVersioningCommand } = await import('@aws-sdk/client-s3');
  const endpoint = process.env.S3_ENDPOINT;
  if (!endpoint && !process.env.S3_BUCKET) throw new Error('Set S3_ENDPOINT for local testing or explicitly select S3_BUCKET for AWS seeding');
  const bucket = process.env.S3_BUCKET ?? 'churchill-local';
  // Bucket creation belongs to Terraform in AWS. Bootstrap emulated buckets only.
  if (endpoint) {
    if (process.env.AWS_LAMBDA_FUNCTION_NAME || !['localhost', '127.0.0.1', 's3'].includes(new URL(endpoint).hostname)) throw new Error('Seed endpoint must be local');
    const client = new S3Client({ endpoint, region: 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: 'test', secretAccessKey: 'test' } });
    try { await client.send(new CreateBucketCommand({ Bucket: bucket })); }
    catch (error) { if (!['BucketAlreadyOwnedByYou', 'BucketAlreadyExists'].includes((error as Error).name)) throw error; }
    await client.send(new PutBucketVersioningCommand({ Bucket: bucket, VersioningConfiguration: { Status: 'Enabled' } }));
  }
  repository = new S3Repository({ bucket, endpoint, key: process.env.S3_KEY ?? 'catalogue.json', region: process.env.AWS_REGION ?? 'us-east-1' });
}
try {
  try {
    await repository.initialize(catalogue);
    console.log(`Seeded ${catalogue.books.length} books and ${catalogue.collections.length} collections. Existing data is never overwritten.`);
  } catch (error) {
    if (!(error instanceof ConflictError)) throw error;
    console.log('An existing catalogue was found and preserved. Use the admin UI to edit it.');
  }
} finally { await repository.close?.(); }
