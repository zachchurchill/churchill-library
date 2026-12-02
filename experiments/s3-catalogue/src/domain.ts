import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { CatalogueError, ConflictError, type Catalogue, type CatalogueRepository, type Command, type Snapshot } from './ports.js';

const id = z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/);
const portableText = z.string().refine(value => !value.includes('\u0000') && !/[\uD800-\uDFFF]/u.test(value), 'Text must be valid Unicode without NUL characters');
const title = portableText.pipe(z.string().trim().min(4).max(200));
const named = z.strictObject({ id, name: portableText.pipe(z.string().trim().min(1).max(100)) });
const book = z.strictObject({ id, title, ownerId: id, authorId: id, genreIds: z.array(id).max(100) });
const collection = z.strictObject({ id, title, description: portableText.pipe(z.string().max(4000)), ownerId: id, bookIds: z.array(id).min(1).max(10000) });
const schema = z.strictObject({
  schemaVersion: z.literal(1), revision: z.string().uuid(),
  owners: z.array(named).max(10000), authors: z.array(named).max(10000), genres: z.array(named).max(1000),
  books: z.array(book).max(10000), collections: z.array(collection).max(10000)
});

function parse<T>(validator: z.ZodType<T>, input: unknown): T {
  const result = validator.safeParse(input);
  if (!result.success) throw new CatalogueError(422, result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ').slice(0, 2000));
  return result.data;
}
function unique(values: string[], label: string): Set<string> {
  if (new Set(values).size !== values.length) throw new CatalogueError(422, `Duplicate ${label}`);
  return new Set(values);
}
function reference(set: Set<string>, value: string, label: string): void {
  if (!set.has(value)) throw new CatalogueError(422, `Unknown ${label}: ${value}`);
}
export function validateCatalogue(input: unknown): Catalogue {
  const c = parse(schema, input);
  const owners = unique(c.owners.map(x => x.id), 'owner ID');
  const authors = unique(c.authors.map(x => x.id), 'author ID');
  const genres = unique(c.genres.map(x => x.id), 'genre ID');
  const books = unique(c.books.map(x => x.id), 'book ID');
  unique(c.collections.map(x => x.id), 'collection ID');
  for (const b of c.books) {
    reference(owners, b.ownerId, 'owner'); reference(authors, b.authorId, 'author');
    unique(b.genreIds, 'book genre'); b.genreIds.forEach(g => reference(genres, g, 'genre'));
  }
  for (const entry of c.collections) {
    reference(owners, entry.ownerId, 'owner'); unique(entry.bookIds, 'collection membership');
    entry.bookIds.forEach(b => reference(books, b, 'book'));
  }
  return c;
}

const commands = z.union([
  ...(['book.create', 'book.update'] as const).map(type => z.strictObject({ type: z.literal(type), book })),
  z.strictObject({ type: z.literal('book.delete'), id }),
  ...(['collection.create', 'collection.update'] as const).map(type => z.strictObject({ type: z.literal(type), collection })),
  z.strictObject({ type: z.literal('collection.delete'), id }),
  ...(['owner.create','owner.update','author.create','author.update','genre.create','genre.update'] as const).map(type => z.strictObject({ type: z.literal(type), entry: named })),
  ...(['owner.delete','author.delete','genre.delete'] as const).map(type => z.strictObject({ type: z.literal(type), id }))
]);

export function applyCommand(catalogue: Catalogue, input: unknown): Catalogue {
  const command = parse(commands, input) as Command;
  const next = structuredClone(validateCatalogue(catalogue));
  const [entity, action] = command.type.split('.');
  const key = ({ book: 'books', collection: 'collections', owner: 'owners', author: 'authors', genre: 'genres' } as const)[entity as 'book'];
  const entries = next[key] as Array<{id: string}>;
  const value = 'book' in command ? command.book : 'collection' in command ? command.collection : 'entry' in command ? command.entry : null;
  const targetId = value?.id ?? ('id' in command ? command.id : '');
  const index = entries.findIndex(x => x.id === targetId);
  if (action === 'create') {
    if (index >= 0) throw new CatalogueError(422, 'This ID already exists');
    entries.push(value!);
  } else {
    if (index < 0) throw new CatalogueError(404, 'The requested record does not exist');
    if (action === 'delete') entries.splice(index, 1);
    else entries[index] = value!;
  }
  next.revision = randomUUID();
  // Referential checks make related deletions explicit instead of silently
  // removing collection memberships or unrelated metadata.
  return validateCatalogue(next);
}

export class CatalogueService {
  constructor(private readonly repository: CatalogueRepository) {}
  read(): Promise<Snapshot> { return this.repository.read(); }
  history() { return this.repository.history(); }
  async execute(command: unknown, expectedEtag: string): Promise<Snapshot> {
    const current = await this.repository.read();
    if (current.etag !== expectedEtag) throw new ConflictError();
    return this.repository.commit(expectedEtag, applyCommand(current.catalogue, command));
  }
  async restore(versionId: string, expectedEtag: string): Promise<Snapshot> {
    const historical = validateCatalogue(await this.repository.readVersion(versionId));
    historical.revision = randomUUID();
    return this.repository.commit(expectedEtag, historical);
  }
}
