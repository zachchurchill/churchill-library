export interface NamedEntry { id: string; name: string }
export interface Book { id: string; title: string; ownerId: string; authorId: string; genreIds: string[] }
export interface Collection { id: string; title: string; description: string; ownerId: string; bookIds: string[] }
export interface Catalogue {
  schemaVersion: 1;
  revision: string;
  owners: NamedEntry[];
  authors: NamedEntry[];
  genres: NamedEntry[];
  books: Book[];
  collections: Collection[];
}
export interface Snapshot { catalogue: Catalogue; etag: string }
export interface Version { id: string; lastModified: string; isLatest: boolean }
export interface CatalogueRepository {
  read(): Promise<Snapshot>;
  /** Atomically commit only if expectedEtag still identifies the current catalogue. */
  commit(expectedEtag: string, catalogue: Catalogue): Promise<Snapshot>;
  /** Create initial data only when no catalogue exists. Never overwrite existing edits. */
  initialize(catalogue: Catalogue): Promise<Snapshot>;
  history(): Promise<Version[]>;
  readVersion(id: string): Promise<Catalogue>;
  close?(): Promise<void>;
}
export class CatalogueError extends Error {
  constructor(public status: number, message: string) { super(message); this.name = 'CatalogueError'; }
}
export class ConflictError extends CatalogueError {
  constructor() { super(409, 'The catalogue has changed. Reload before saving; your edits have not been applied.'); }
}
export type Command =
  | { type: 'book.create' | 'book.update'; book: Book }
  | { type: 'book.delete'; id: string }
  | { type: 'collection.create' | 'collection.update'; collection: Collection }
  | { type: 'collection.delete'; id: string }
  | { type: 'owner.create' | 'owner.update' | 'author.create' | 'author.update' | 'genre.create' | 'genre.update'; entry: NamedEntry }
  | { type: 'owner.delete' | 'author.delete' | 'genre.delete'; id: string };
