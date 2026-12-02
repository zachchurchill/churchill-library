import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  CreateBucketCommand, DeleteBucketCommand, DeleteObjectsCommand, GetObjectCommand,
  ListObjectVersionsCommand, PutBucketVersioningCommand, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { Pool } from 'pg';
import { CatalogueService } from '../src/domain.js';
import { S3Repository } from '../src/adapters/s3.js';
import { PostgresRepository } from '../src/adapters/postgres.js';
import { CatalogueError, ConflictError, type Catalogue, type CatalogueRepository } from '../src/ports.js';

const integration = process.env.INTEGRATION_TESTS === '1';
const endpoint = process.env.S3_ENDPOINT ?? 'http://127.0.0.1:5005';
const region = process.env.AWS_REGION ?? 'us-east-1';
const connectionString = process.env.DATABASE_URL ?? 'postgres://catalogue:catalogue@127.0.0.1:55432/catalogue';

function client(): S3Client {
  return new S3Client({ endpoint, region, forcePathStyle: true, credentials: { accessKeyId: 'test', secretAccessKey: 'test' } });
}

function fixture(): Catalogue {
  return {
    schemaVersion: 1, revision: randomUUID(),
    owners: [{ id: 'owner-2', name: 'Second Owner' }, { id: 'owner-1', name: 'First Owner' }],
    authors: [{ id: 'author-1', name: 'First Author' }],
    genres: [{ id: 'genre-2', name: 'Mystery' }, { id: 'genre-1', name: 'Fiction' }],
    books: [
      { id: 'book-2', title: 'Second Book', ownerId: 'owner-1', authorId: 'author-1', genreIds: ['genre-1', 'genre-2'] },
      { id: 'book-1', title: 'First Book', ownerId: 'owner-2', authorId: 'author-1', genreIds: [] },
    ],
    collections: [{ id: 'collection-1', title: 'Reading List', description: 'Shared family books', ownerId: 'owner-2', bookIds: ['book-1', 'book-2'] }],
  };
}

interface StoreFixture {
  repository: CatalogueRepository;
  bucket?: string;
  reopen(): CatalogueRepository;
  cleanup(): Promise<void>;
}

async function s3Fixture(): Promise<StoreFixture> {
  const bucket = `churchill-contract-${randomUUID()}`;
  const admin = client();
  await admin.send(new CreateBucketCommand({ Bucket: bucket }));
  await admin.send(new PutBucketVersioningCommand({ Bucket: bucket, VersioningConfiguration: { Status: 'Enabled' } }));
  const repositories: S3Repository[] = [];
  const reopen = () => {
    const repository = new S3Repository({ bucket, client: client() });
    repositories.push(repository);
    return repository;
  };
  return {
    bucket, repository: reopen(), reopen,
    async cleanup() {
      await Promise.all(repositories.map(r => r.close()));
      let remaining = true;
      while (remaining) {
        const versions = await admin.send(new ListObjectVersionsCommand({ Bucket: bucket }));
        const objects = [...(versions.Versions ?? []), ...(versions.DeleteMarkers ?? [])].map(v => ({ Key: v.Key!, VersionId: v.VersionId! }));
        if (objects.length) await admin.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objects } }));
        remaining = versions.IsTruncated ?? false;
      }
      await admin.send(new DeleteBucketCommand({ Bucket: bucket }));
      admin.destroy();
    },
  };
}

async function pgFixture(): Promise<StoreFixture> {
  const schema = `contract_${randomUUID().replaceAll('-', '')}`;
  const repositories: PostgresRepository[] = [];
  const reopen = () => {
    const repository = new PostgresRepository({ connectionString, schema });
    repositories.push(repository);
    return repository;
  };
  return {
    repository: reopen(), reopen,
    async cleanup() {
      await Promise.all(repositories.map(r => r.close()));
      const pool = new Pool({ connectionString });
      try { await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { await pool.end(); }
    },
  };
}

for (const [name, create] of [['S3', s3Fixture], ['PostgreSQL', pgFixture]] as const) {
  test(`${name} repository contract`, { skip: !integration }, async t => {
    await t.test('initializes without overwriting existing edits and preserves ordering', async () => {
      const store = await create();
      try {
        await assert.rejects(store.repository.read(), e => e instanceof CatalogueError && e.status === 404);
        const initial = fixture();
        await store.repository.initialize(initial);
        assert.deepEqual((await store.repository.read()).catalogue, initial);
        await assert.rejects(store.repository.initialize(fixture()), ConflictError);
        assert.deepEqual((await store.repository.read()).catalogue, initial);
      } finally { await store.cleanup(); }
    });

    await t.test('commits commands, rejects stale edits, and survives reopening', async () => {
      const store = await create();
      try {
        const initial = await store.repository.initialize(fixture());
        const service = new CatalogueService(store.repository);
        const book = { ...initial.catalogue.books[0], title: 'Changed and persisted' };
        const saved = await service.execute({ type: 'book.update', book }, initial.etag);
        assert.notEqual(saved.etag, initial.etag);
        assert.notEqual(saved.catalogue.revision, initial.catalogue.revision);
        await assert.rejects(service.execute({ type: 'book.update', book: { ...book, title: 'Stale overwrite' } }, initial.etag), ConflictError);
        await store.repository.close?.();
        assert.deepEqual((await store.reopen().read()).catalogue, saved.catalogue);
      } finally { await store.cleanup(); }
    });

    await t.test('allows exactly one writer for simultaneous commits from one ETag', async () => {
      const store = await create();
      try {
        const initial = await store.repository.initialize(fixture());
        const one = structuredClone(initial.catalogue);
        const two = structuredClone(initial.catalogue);
        one.revision = randomUUID(); two.revision = randomUUID();
        one.books[0].title = 'First concurrent writer';
        two.books[0].title = 'Second concurrent writer';
        const other = store.reopen();
        const results = await Promise.allSettled([
          store.repository.commit(initial.etag, one), other.commit(initial.etag, two),
        ]);
        assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
        const rejected = results.find(r => r.status === 'rejected');
        assert(rejected?.status === 'rejected' && rejected.reason instanceof ConflictError);
        const successful = results.find(r => r.status === 'fulfilled');
        assert(successful?.status === 'fulfilled');
        assert.deepEqual(await store.repository.read(), successful.value);
      } finally { await store.cleanup(); }
    });

    await t.test('validates data before commit and never publishes broken relationships', async () => {
      const store = await create();
      try {
        const initial = await store.repository.initialize(fixture());
        const invalid = structuredClone(initial.catalogue);
        invalid.revision = randomUUID(); invalid.books[0].ownerId = 'missing';
        await assert.rejects(store.repository.commit(initial.etag, invalid), e => e instanceof CatalogueError && e.status === 422);
        assert.deepEqual(await store.repository.read(), initial);
        await assert.rejects(store.repository.commit(initial.etag, initial.catalogue), e => e instanceof CatalogueError && e.status === 422);
      } finally { await store.cleanup(); }
    });

    await t.test('restores history as a new conditional commit and retains later versions', async () => {
      const store = await create();
      try {
        const initial = await store.repository.initialize(fixture());
        const initialHistory = await store.repository.history();
        assert.equal(initialHistory.length, 1);
        const service = new CatalogueService(store.repository);
        const saved = await service.execute({ type: 'book.update', book: { ...initial.catalogue.books[0], title: 'Later version' } }, initial.etag);
        const restored = await service.restore(initialHistory[0].id, saved.etag);
        assert.equal(restored.catalogue.books[0].title, initial.catalogue.books[0].title);
        assert.notEqual(restored.catalogue.revision, initial.catalogue.revision);
        assert.equal((await store.repository.history()).length, 3);
        assert.equal((await store.repository.history()).filter(v => v.isLatest).length, 1);
        assert.deepEqual(await store.repository.readVersion(initialHistory[0].id), initial.catalogue);
        await assert.rejects(service.restore(initialHistory[0].id, saved.etag), ConflictError);
      } finally { await store.cleanup(); }
    });

    await t.test('persists relational removals and membership order changes', async () => {
      const store = await create();
      try {
        const initial = await store.repository.initialize(fixture());
        const next = structuredClone(initial.catalogue);
        next.revision = randomUUID();
        next.collections[0].bookIds = ['book-2'];
        next.books = [next.books[0]];
        next.books[0].genreIds = ['genre-2', 'genre-1'];
        next.owners = [next.owners[1], next.owners[0]];
        await store.repository.commit(initial.etag, next);
        assert.deepEqual((await store.repository.read()).catalogue, next);
      } finally { await store.cleanup(); }
    });
  });
}

test('S3-to-PostgreSQL export/import preserves every entity and relationship', { skip: !integration }, async () => {
  const s3 = await s3Fixture();
  const pg = await pgFixture();
  try {
    const initial = fixture();
    await s3.repository.initialize(initial);
    const exported = JSON.parse(JSON.stringify((await s3.repository.read()).catalogue));
    await pg.repository.initialize(exported);
    assert.deepEqual((await pg.repository.read()).catalogue, initial);
  } finally { await s3.cleanup(); await pg.cleanup(); }
});

test('S3 emulator enforces conditional PutObject instead of only adapter-side checks', { skip: !integration }, async () => {
  const bucket = `churchill-conditional-${randomUUID()}`;
  const s3 = client();
  try {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
    const initial = await s3.send(new PutObjectCommand({ Bucket: bucket, Key: 'test.json', Body: 'first', IfNoneMatch: '*' }));
    await assert.rejects(s3.send(new PutObjectCommand({ Bucket: bucket, Key: 'test.json', Body: 'overwritten', IfNoneMatch: '*' })), e => (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 412);
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: 'test.json', Body: 'second', IfMatch: initial.ETag }));
    await assert.rejects(s3.send(new PutObjectCommand({ Bucket: bucket, Key: 'test.json', Body: 'stale', IfMatch: initial.ETag })), e => (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 412);
    const current = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: 'test.json' }));
    assert.equal(await current.Body!.transformToString(), 'second');
  } finally {
    await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: [{ Key: 'test.json' }] } }));
    await s3.send(new DeleteBucketCommand({ Bucket: bucket }));
    s3.destroy();
  }
});

test('S3 history follows pagination markers and excludes other object keys', async () => {
  const calls: ListObjectVersionsCommand[] = [];
  const fakeClient = {
    async send(command: ListObjectVersionsCommand) {
      calls.push(command);
      if (calls.length === 1) return {
        IsTruncated: true, NextKeyMarker: 'catalogue.json', NextVersionIdMarker: 'current',
        Versions: [
          { Key: 'catalogue.json', VersionId: 'current', LastModified: new Date('2026-01-02T00:00:00Z'), IsLatest: true },
          { Key: 'catalogue.json-not-the-catalogue', VersionId: 'other', LastModified: new Date('2026-01-03T00:00:00Z'), IsLatest: true },
        ],
      };
      return { IsTruncated: false, Versions: [{ Key: 'catalogue.json', VersionId: 'historical', LastModified: new Date('2026-01-01T00:00:00Z'), IsLatest: false }] };
    },
  } as unknown as S3Client;
  const repository = new S3Repository({ bucket: 'unit-test', client: fakeClient });
  assert.deepEqual((await repository.history()).map(v => v.id), ['current', 'historical']);
  assert.equal(calls[1].input.KeyMarker, 'catalogue.json');
  assert.equal(calls[1].input.VersionIdMarker, 'current');
  assert.equal(calls[1].input.Prefix, 'catalogue.json');
});

test('S3 failed persistence does not acknowledge success or change the current snapshot', { skip: !integration }, async () => {
  const store = await s3Fixture();
  const backingClient = client();
  const failingClient = {
    async send(command: GetObjectCommand | PutObjectCommand) {
      if (command instanceof PutObjectCommand) throw new Error('Injected storage outage');
      return backingClient.send(command);
    },
  } as unknown as S3Client;
  try {
    const initial = await store.repository.initialize(fixture());
    const next = structuredClone(initial.catalogue);
    next.revision = randomUUID(); next.books[0].title = 'Must not be published';
    const failing = new S3Repository({ bucket: store.bucket!, client: failingClient });
    await assert.rejects(failing.commit(initial.etag, next), /Injected storage outage/);
    assert.deepEqual(await store.repository.read(), initial);
  } finally { backingClient.destroy(); await store.cleanup(); }
});

test('S3 refuses corrupted and unexpected private fields from stored objects', { skip: !integration }, async () => {
  const store = await s3Fixture();
  const admin = client();
  try {
    await store.repository.initialize(fixture());
    const injected = { ...fixture(), credentials: { password: 'must-not-pass-schema' } };
    await admin.send(new PutObjectCommand({ Bucket: store.bucket!, Key: 'catalogue.json', Body: JSON.stringify(injected) }));
    await assert.rejects(store.repository.read(), e => e instanceof CatalogueError && e.status === 422);
    await admin.send(new PutObjectCommand({ Bucket: store.bucket!, Key: 'catalogue.json', Body: '{bad JSON' }));
    await assert.rejects(store.repository.read(), SyntaxError);
  } finally { admin.destroy(); await store.cleanup(); }
});
