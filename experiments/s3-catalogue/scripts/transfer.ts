import { writeFile, readFile } from 'node:fs/promises';
import { S3Repository } from '../src/adapters/s3.js';
import { PostgresRepository } from '../src/adapters/postgres.js';
import { validateCatalogue } from '../src/domain.js';
import type { CatalogueRepository } from '../src/ports.js';

const repository: CatalogueRepository = process.env.CATALOG_STORE === 'postgres'
  ? new PostgresRepository({ connectionString: process.env.DATABASE_URL ?? 'postgres://catalogue:catalogue@127.0.0.1:55432/catalogue' })
  : new S3Repository({ bucket: process.env.S3_BUCKET ?? 'churchill-local', key: process.env.S3_KEY ?? 'catalogue.json', endpoint: process.env.S3_ENDPOINT, region: process.env.AWS_REGION ?? 'us-east-1' });
const [operation, file] = process.argv.slice(2);
try {
  if (!file || !['export', 'import'].includes(operation)) throw new Error('Usage: tsx scripts/transfer.ts export|import FILE');
  if (operation === 'export') await writeFile(file, JSON.stringify((await repository.read()).catalogue, null, 2) + '\n');
  else await repository.initialize(validateCatalogue(JSON.parse(await readFile(file, 'utf8'))));
  console.log(`${operation} complete`);
} finally { await repository.close?.(); }
