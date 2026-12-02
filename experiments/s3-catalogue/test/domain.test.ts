import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { applyCommand, CatalogueService, validateCatalogue } from '../src/domain.js';
import { CatalogueError, ConflictError, type Catalogue, type CatalogueRepository, type Snapshot } from '../src/ports.js';

const seed = validateCatalogue(JSON.parse(await readFile(new URL('../fixtures/catalogue.json', import.meta.url), 'utf8')));
test('public fixture preserves the captured catalogue and cross-owner collection memberships', () => {
  assert.equal(seed.books.length, 75); assert.equal(seed.collections.length, 4);
  assert.equal(seed.collections.reduce((n, c) => n + c.bookIds.length, 0), 74);
  assert.ok(seed.collections.some(c => c.bookIds.some(id => seed.books.find(b => b.id === id)!.ownerId !== c.ownerId)));
});
test('unknown/private fields and dangling references are rejected', () => {
  assert.throws(() => applyCommand(seed, { type: 'book.update', book: { ...seed.books[0], title: 'NUL\u0000 title' } }), CatalogueError);
  assert.throws(() => applyCommand(seed, { type: 'book.update', book: { ...seed.books[0], title: 'Surrogate\ud800' } }), CatalogueError);
  assert.throws(() => validateCatalogue({ ...seed, password: 'never publish' }), CatalogueError);
  assert.throws(() => applyCommand(seed, { type: 'book.update', book: { ...seed.books[0], ownerId: 'missing' } }), CatalogueError);
  assert.throws(() => applyCommand(seed, { type: 'collection.update', collection: { ...seed.collections[0], bookIds: [] } }), CatalogueError);
  assert.throws(() => applyCommand(seed, { type: 'collection.update', collection: { ...seed.collections[0], bookIds: ['missing'] } }), CatalogueError);
});
test('commands copy data, revise once and reject duplicate creates/referenced deletes', () => {
  const updated = applyCommand(seed, { type: 'book.update', book: { ...seed.books[0], title: 'A changed book' } });
  assert.notEqual(updated.revision, seed.revision);
  assert.equal(seed.books[0].title, 'Fourth Wing (The Empyrean #1)');
  assert.throws(() => applyCommand(seed, { type: 'book.create', book: seed.books[0] }), CatalogueError);
  assert.throws(() => applyCommand(seed, { type: 'book.delete', id: seed.collections[0].bookIds[0] }), CatalogueError);
});
test('metadata and collection CRUD retain referential rules', () => {
  let c = applyCommand(seed, { type: 'genre.create', entry: { id: 'new-genre', name: 'Essays' } });
  c = applyCommand(c, { type: 'genre.update', entry: { id: 'new-genre', name: 'Collected essays' } });
  c = applyCommand(c, { type: 'genre.delete', id: 'new-genre' });
  assert.equal(c.genres.length, seed.genres.length);
  c = applyCommand(c, { type: 'collection.create', collection: { id: 'new-collection', title: 'An experimental list', description: '', ownerId: seed.owners[0].id, bookIds: [seed.books[0].id] } });
  c = applyCommand(c, { type: 'collection.delete', id: 'new-collection' });
  assert.equal(c.collections.length, seed.collections.length);
});
class FakeRepository implements CatalogueRepository {
  snapshot: Snapshot = { catalogue: structuredClone(seed), etag: '"first"' };
  fail = false;
  async read() { return structuredClone(this.snapshot); }
  async initialize(c: Catalogue) { return { catalogue: c, etag: '"init"' }; }
  async commit(expected: string, c: Catalogue) {
    if (this.fail) throw new Error('storage unavailable');
    if (expected !== this.snapshot.etag) throw new ConflictError();
    this.snapshot = { catalogue: c, etag: `"${c.revision}"` }; return this.read();
  }
  async history() { return []; }
  async readVersion() { return structuredClone(seed); }
}
test('stale commands, failed writes and restores do not overwrite a newer snapshot', async () => {
  const repository = new FakeRepository(); const service = new CatalogueService(repository);
  await assert.rejects(service.execute({ type: 'book.delete', id: '4' }, '"stale"'), ConflictError);
  repository.fail = true;
  await assert.rejects(service.execute({ type: 'book.update', book: { ...seed.books[0], title: 'Not committed' } }, '"first"'), /unavailable/);
  assert.deepEqual(repository.snapshot.catalogue, seed);
  repository.fail = false;
  const restored = await service.restore('old', '"first"');
  assert.notEqual(restored.catalogue.revision, seed.revision);
  await assert.rejects(service.restore('old', '"first"'), ConflictError);
});
