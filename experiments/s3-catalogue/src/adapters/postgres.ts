import { Pool, type PoolClient } from 'pg';
import { validateCatalogue } from '../domain.js';
import { CatalogueError, ConflictError, type Catalogue, type CatalogueRepository, type Snapshot, type Version } from '../ports.js';

interface Options { connectionString: string; schema?: string }
type RecordRow = Record<string, unknown>;

/** Normalized rows are authoritative. JSON is retained only as restore history. */
export class PostgresRepository implements CatalogueRepository {
  private readonly pool: Pool;
  private readonly namespace: string;
  private setupPromise?: Promise<void>;
  private closed = false;

  constructor(options: Options) {
    const schema = options.schema ?? 'catalogue_experiment';
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema)) throw new Error('Invalid PostgreSQL schema name.');
    this.namespace = `"${schema}"`;
    this.pool = new Pool({ connectionString: options.connectionString, max: 5, connectionTimeoutMillis: 5000 });
  }

  private table(name: string): string { return `${this.namespace}."${name}"`; }
  private etag(revision: string): string { return JSON.stringify(revision); }

  private async setup(): Promise<void> {
    this.setupPromise ??= this.createSchema().catch(error => { this.setupPromise = undefined; throw error; });
    return this.setupPromise;
  }

  private async createSchema(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // PostgreSQL IF NOT EXISTS DDL alone is not safe against simultaneous cold starts.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`churchill:${this.namespace}`]);
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${this.namespace}`);
      await client.query(`CREATE TABLE IF NOT EXISTS ${this.table('state')} (
        singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton), revision text NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp())`);
      for (const table of ['owners', 'authors', 'genres']) {
        await client.query(`CREATE TABLE IF NOT EXISTS ${this.table(table)} (
          id text PRIMARY KEY, name text NOT NULL, position integer NOT NULL)`);
      }
      await client.query(`CREATE TABLE IF NOT EXISTS ${this.table('books')} (
        id text PRIMARY KEY, title text NOT NULL,
        owner_id text NOT NULL REFERENCES ${this.table('owners')}(id) DEFERRABLE INITIALLY DEFERRED,
        author_id text NOT NULL REFERENCES ${this.table('authors')}(id) DEFERRABLE INITIALLY DEFERRED,
        position integer NOT NULL)`);
      await client.query(`CREATE TABLE IF NOT EXISTS ${this.table('book_genres')} (
        book_id text NOT NULL REFERENCES ${this.table('books')}(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
        genre_id text NOT NULL REFERENCES ${this.table('genres')}(id) DEFERRABLE INITIALLY DEFERRED,
        position integer NOT NULL, PRIMARY KEY (book_id, genre_id))`);
      await client.query(`CREATE TABLE IF NOT EXISTS ${this.table('collections')} (
        id text PRIMARY KEY, title text NOT NULL, description text NOT NULL,
        owner_id text NOT NULL REFERENCES ${this.table('owners')}(id) DEFERRABLE INITIALLY DEFERRED,
        position integer NOT NULL)`);
      await client.query(`CREATE TABLE IF NOT EXISTS ${this.table('collection_books')} (
        collection_id text NOT NULL REFERENCES ${this.table('collections')}(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
        book_id text NOT NULL REFERENCES ${this.table('books')}(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
        position integer NOT NULL, PRIMARY KEY (collection_id, book_id))`);
      await client.query(`CREATE TABLE IF NOT EXISTS ${this.table('history')} (
        version_id text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), snapshot jsonb NOT NULL)`);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }

  private async readRows(client: PoolClient, revision: string): Promise<Catalogue> {
    const rows: Record<string, RecordRow[]> = {};
    for (const table of ['owners', 'authors', 'genres', 'books', 'book_genres', 'collections', 'collection_books']) {
      rows[table] = (await client.query(`SELECT * FROM ${this.table(table)} ORDER BY position, ${table === 'book_genres' ? 'book_id, genre_id' : table === 'collection_books' ? 'collection_id, book_id' : 'id'}`)).rows;
    }
    return validateCatalogue({
      schemaVersion: 1, revision,
      owners: rows.owners.map(r => ({ id: r.id, name: r.name })),
      authors: rows.authors.map(r => ({ id: r.id, name: r.name })),
      genres: rows.genres.map(r => ({ id: r.id, name: r.name })),
      books: rows.books.map(r => ({ id: r.id, title: r.title, ownerId: r.owner_id, authorId: r.author_id,
        genreIds: rows.book_genres.filter(g => g.book_id === r.id).map(g => g.genre_id) })),
      collections: rows.collections.map(r => ({ id: r.id, title: r.title, description: r.description, ownerId: r.owner_id,
        bookIds: rows.collection_books.filter(b => b.collection_id === r.id).map(b => b.book_id) })),
    });
  }

  async read(): Promise<Snapshot> {
    await this.setup();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const state = await client.query(`SELECT revision FROM ${this.table('state')} WHERE singleton`);
      if (!state.rowCount) throw new CatalogueError(404, 'Catalogue not initialized.');
      const revision: string = state.rows[0].revision;
      const catalogue = await this.readRows(client, revision);
      await client.query('COMMIT');
      return { catalogue, etag: this.etag(revision) };
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }

  private async upsert(client: PoolClient, table: string, columns: string[], values: unknown[]): Promise<void> {
    const names = columns.map(c => `"${c}"`);
    const changed = columns.slice(1).map(c => `"${c}" = EXCLUDED."${c}"`).join(', ');
    const existing = columns.slice(1).map(c => `${this.table(table)}."${c}"`).join(', ');
    const incoming = columns.slice(1).map(c => `EXCLUDED."${c}"`).join(', ');
    await client.query(`INSERT INTO ${this.table(table)} (${names.join(', ')}) VALUES (${values.map((_, i) => `$${i + 1}`).join(', ')})
      ON CONFLICT (id) DO UPDATE SET ${changed} WHERE (${existing}) IS DISTINCT FROM (${incoming})`, values);
  }

  private async writeRows(client: PoolClient, next: Catalogue): Promise<void> {
    // Remove obsolete join edges before referenced records. All FK checks are deferred.
    const oldBookGenres = (await client.query(`SELECT book_id, genre_id, position FROM ${this.table('book_genres')} ORDER BY position`)).rows;
    const oldCollectionBooks = (await client.query(`SELECT collection_id, book_id, position FROM ${this.table('collection_books')} ORDER BY position`)).rows;
    for (const table of ['collections', 'books', 'owners', 'authors', 'genres'] as const) {
      await client.query(`DELETE FROM ${this.table(table)} WHERE NOT (id = ANY($1::text[]))`, [next[table].map(row => row.id)]);
    }
    for (const table of ['owners', 'authors', 'genres'] as const) {
      for (const [i, row] of next[table].entries()) await this.upsert(client, table, ['id', 'name', 'position'], [row.id, row.name, i]);
    }
    for (const [i, book] of next.books.entries()) {
      await this.upsert(client, 'books', ['id', 'title', 'owner_id', 'author_id', 'position'], [book.id, book.title, book.ownerId, book.authorId, i]);
      const previous: string[] = oldBookGenres.filter(r => r.book_id === book.id).map(r => r.genre_id);
      if (JSON.stringify(previous) !== JSON.stringify(book.genreIds)) {
        await client.query(`DELETE FROM ${this.table('book_genres')} WHERE book_id = $1`, [book.id]);
        for (const [position, genre] of book.genreIds.entries()) {
          await client.query(`INSERT INTO ${this.table('book_genres')} (book_id, genre_id, position) VALUES ($1, $2, $3)`, [book.id, genre, position]);
        }
      }
    }
    for (const [i, collection] of next.collections.entries()) {
      await this.upsert(client, 'collections', ['id', 'title', 'description', 'owner_id', 'position'], [collection.id, collection.title, collection.description, collection.ownerId, i]);
      const previous: string[] = oldCollectionBooks.filter(r => r.collection_id === collection.id).map(r => r.book_id);
      if (JSON.stringify(previous) !== JSON.stringify(collection.bookIds)) {
        await client.query(`DELETE FROM ${this.table('collection_books')} WHERE collection_id = $1`, [collection.id]);
        for (const [position, book] of collection.bookIds.entries()) {
          await client.query(`INSERT INTO ${this.table('collection_books')} (collection_id, book_id, position) VALUES ($1, $2, $3)`, [collection.id, book, position]);
        }
      }
    }
  }

  async initialize(input: Catalogue): Promise<Snapshot> {
    const catalogue = validateCatalogue(input);
    await this.setup();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const state = await client.query(`INSERT INTO ${this.table('state')} (singleton, revision) VALUES (true, $1) ON CONFLICT DO NOTHING RETURNING revision`, [catalogue.revision]);
      if (!state.rowCount) throw new ConflictError();
      await this.writeRows(client, catalogue);
      await client.query(`INSERT INTO ${this.table('history')} (version_id, snapshot) VALUES ($1, $2::jsonb)`, [catalogue.revision, JSON.stringify(catalogue)]);
      await client.query('COMMIT');
      return { catalogue, etag: this.etag(catalogue.revision) };
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }

  async commit(expectedEtag: string, input: Catalogue): Promise<Snapshot> {
    const catalogue = validateCatalogue(input);
    await this.setup();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const state = await client.query(`SELECT revision FROM ${this.table('state')} WHERE singleton FOR UPDATE`);
      if (!state.rowCount) throw new CatalogueError(404, 'Catalogue not initialized.');
      const revision: string = state.rows[0].revision;
      if (this.etag(revision) !== expectedEtag) throw new ConflictError();
      if (revision === catalogue.revision) throw new CatalogueError(422, 'A commit must have a new catalogue revision.');
      await this.writeRows(client, catalogue);
      await client.query(`UPDATE ${this.table('state')} SET revision = $1, updated_at = clock_timestamp() WHERE singleton`, [catalogue.revision]);
      await client.query(`INSERT INTO ${this.table('history')} (version_id, snapshot) VALUES ($1, $2::jsonb)`, [catalogue.revision, JSON.stringify(catalogue)]);
      await client.query('COMMIT');
      return { catalogue, etag: this.etag(catalogue.revision) };
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }

  async history(): Promise<Version[]> {
    await this.setup();
    const result = await this.pool.query(`SELECT h.version_id, h.created_at, h.version_id = s.revision AS is_latest
      FROM ${this.table('history')} h CROSS JOIN ${this.table('state')} s ORDER BY h.created_at DESC, h.version_id`);
    return result.rows.map(row => ({ id: row.version_id, lastModified: new Date(row.created_at).toISOString(), isLatest: row.is_latest }));
  }

  async readVersion(id: string): Promise<Catalogue> {
    await this.setup();
    const result = await this.pool.query(`SELECT snapshot FROM ${this.table('history')} WHERE version_id = $1`, [id]);
    if (!result.rowCount) throw new CatalogueError(404, 'Historical version not found.');
    return validateCatalogue(result.rows[0].snapshot);
  }

  async close(): Promise<void> {
    if (!this.closed) { this.closed = true; await this.pool.end(); }
  }
}
