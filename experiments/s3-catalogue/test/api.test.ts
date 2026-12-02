import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CatalogueService, validateCatalogue } from '../src/domain.js';
import { CatalogueError, ConflictError, type Catalogue, type CatalogueRepository, type Snapshot } from '../src/ports.js';
import { createApi, type AuditRecord } from '../src/api.js';

const seed = validateCatalogue(JSON.parse(await readFile(new URL('../fixtures/catalogue.json', import.meta.url), 'utf8')));
class MemoryRepository implements CatalogueRepository {
  snapshot: Snapshot = { catalogue: structuredClone(seed), etag: '"initial"' };
  fail = false;
  async read() { return structuredClone(this.snapshot); }
  async initialize(c: Catalogue) { this.snapshot = { catalogue: c, etag: '"initial"' }; return this.read(); }
  async commit(expected: string, c: Catalogue) {
    if (this.fail) throw new Error('secret database connection password');
    if (expected !== this.snapshot.etag) throw new ConflictError();
    this.snapshot = { catalogue: c, etag: `"${c.revision}"` }; return this.read();
  }
  async history() { return [{ id: 'old', lastModified: new Date().toISOString(), isLatest: false }]; }
  async readVersion() { return structuredClone(seed); }
}
function setup() {
  const repository = new MemoryRepository();
  const audit: AuditRecord[] = [];
  const api = createApi({ service: new CatalogueService(repository), verifyAdmin: async authorization => {
    if (authorization !== 'Bearer fixture-token') throw new CatalogueError(401, 'A valid access token is required');
    return { subject: 'verified-admin' };
  }, audit: record => audit.push(record) });
  const request = (path: string, method = 'GET', body?: unknown, etag?: string, authorized = true) => api(new Request(`https://catalogue.test${path}`, { method, headers: { ...(authorized ? { Authorization: 'Bearer fixture-token' } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(etag ? { 'If-Match': etag } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }));
  return { repository, audit, api, request };
}

test('every administrative route requires authentication, including history and reads', async () => {
  const { request, audit } = setup();
  for (const [path, method] of [['/api/catalogue', 'GET'], ['/api/history', 'GET'], ['/api/commands', 'POST'], ['/api/restore', 'POST']]) {
    const response = await request(path, method, undefined, undefined, false);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('www-authenticate'), 'Bearer');
  }
  assert.equal(audit.length, 0);
});

test('command commits expose new revisions; a second stale editor cannot overwrite them', async () => {
  const { request, repository, audit } = setup();
  const initial = await request('/api/catalogue');
  assert.equal(initial.status, 200); assert.equal(initial.headers.get('etag'), '"initial"');
  assert.equal(initial.headers.get('cache-control'), 'no-store');
  const command = { type: 'book.update', book: { ...seed.books[0], title: 'A revised catalogue title' } };
  assert.equal((await request('/api/commands', 'POST', command)).status, 428);
  const committed = await request('/api/commands', 'POST', command, '"initial"');
  assert.equal(committed.status, 200);
  assert.notEqual(committed.headers.get('etag'), '"initial"');
  const stale = await request('/api/commands', 'POST', { ...command, book: { ...command.book, title: 'An outdated edit' } }, '"initial"');
  assert.equal(stale.status, 409);
  assert.equal(repository.snapshot.catalogue.books[0].title, 'A revised catalogue title');
  assert.ok(audit.every(record => record.subject === 'verified-admin'));
  assert.ok(!JSON.stringify(audit).includes('fixture-token'));
  assert.ok(!JSON.stringify(audit).includes('A revised catalogue title'));
});

test('storage errors do not report success or reveal private errors; invalid payloads are rejected', async () => {
  const { request, repository, api } = setup();
  const command = { type: 'book.update', book: { ...seed.books[0], title: 'A proposed edit' } };
  repository.fail = true;
  const failed = await request('/api/commands', 'POST', command, '"initial"');
  assert.equal(failed.status, 500); assert.ok(!(await failed.text()).includes('password'));
  assert.deepEqual(repository.snapshot.catalogue, seed);
  repository.fail = false;
  assert.equal((await request('/api/commands', 'POST', { ...command, secret: true }, '"initial"')).status, 422);
  assert.equal((await api(new Request('https://catalogue.test/api/commands', { method: 'POST', headers: { Authorization: 'Bearer fixture-token', 'Content-Type': 'application/json', 'If-Match': '"initial"' }, body: '{' }))).status, 400);
  assert.equal((await request('/api/commands', 'POST', { padding: 'x'.repeat(300_000) }, '"initial"')).status, 413);
});

test('restore validates its input and creates a new conditional revision', async () => {
  const { request } = setup();
  const history = await request('/api/history');
  assert.equal(history.status, 200); assert.equal((await history.json()).versions[0].id, 'old');
  assert.equal((await request('/api/restore', 'POST', { versionId: 'old', unexpected: true }, '"initial"')).status, 400);
  const restored = await request('/api/restore', 'POST', { versionId: 'old' }, '"initial"');
  assert.equal(restored.status, 200);
  assert.notEqual((await restored.json()).catalogue.revision, seed.revision);
  assert.equal((await request('/api/restore', 'POST', { versionId: 'old' }, '"initial"')).status, 409);
});
