import type { Book, Catalogue, Collection, Command, NamedEntry, Snapshot, Version } from '../src/ports.js';

interface AuthConfig { issuer: string; clientId: string; scope: string; adminGroup?: string; redirectUri?: string; authorizationEndpoint?: string; tokenEndpoint?: string; logoutEndpoint?: string }
interface Config { apiBaseUrl: string; auth?: AuthConfig; issuer?: string; clientId?: string; scope?: string; redirectUri?: string }
interface Discovery { authorization_endpoint: string; token_endpoint: string }
const app = document.querySelector<HTMLElement>('#app')!;
const notice = document.querySelector<HTMLElement>('#notice')!;
const sessionActions = document.querySelector<HTMLElement>('#session-actions')!;
let catalogue: Catalogue;
let config: Config;
let accessToken = '';
let etag = '';
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let adminLoading = false;
let writePending = false;
let reviewLoading = false;
let revisionReview: { latest?: Snapshot; acknowledged: boolean } | undefined;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function message(text: string, kind = 'info') {
  notice.textContent = text; notice.dataset.kind = kind; notice.hidden = false;
  notice.setAttribute('role', kind === 'error' || kind === 'conflict' ? 'alert' : 'status');
}
function errorMessage(error: unknown) { return error instanceof Error ? error.message : 'The request could not be completed.'; }
function action(text: string, handler: () => void | Promise<void>, className = '') {
  const button = el('button', text, className); button.type = 'button';
  button.addEventListener('click', () => void Promise.resolve(handler()).catch(error => message(errorMessage(error), 'error')));
  return button;
}
function field(label: string, control: HTMLElement) {
  const wrapper = el('div', undefined, 'field');
  const name = el('label', label); name.htmlFor = control.id; wrapper.append(name, control); return wrapper;
}
function input(id: string, value = '', required = true) {
  const node = el('input'); node.id = id; node.name = id; node.value = value; node.required = required; return node;
}
function select(id: string, entries: { id: string; name: string }[], emptyLabel?: string) {
  const node = el('select'); node.id = id; node.name = id;
  if (emptyLabel) { const blank = el('option', emptyLabel); blank.value = ''; node.append(blank); }
  for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
    const option = el('option', entry.name); option.value = entry.id; node.append(option);
  }
  return node;
}
function selected(node: HTMLSelectElement) { return [...node.selectedOptions].map(option => option.value); }
function choose(node: HTMLSelectElement, ids: string[]) { for (const option of node.options) option.selected = ids.includes(option.value); }
function named(entries: NamedEntry[], id: string) { return entries.find(entry => entry.id === id)?.name ?? 'Unknown'; }
function summary(collection: Collection) {
  const books = catalogue.books.filter(book => collection.bookIds.includes(book.id));
  const authors = new Set(books.map(book => book.authorId));
  const genres = new Set(books.flatMap(book => book.genreIds));
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
  return `Contains ${plural(books.length, 'book')}, from ${plural(authors.size, 'author')}, spanning ${plural(genres.size, 'genre')}`;
}
function authConfig(): AuthConfig {
  const auth = config.auth ?? { issuer: config.issuer!, clientId: config.clientId!, scope: config.scope ?? 'catalogue/write', redirectUri: config.redirectUri };
  if (!auth.issuer || !auth.clientId) throw new Error('Administrator sign-in is not configured.');
  return auth;
}
async function discovery() {
  const auth = authConfig();
  if (auth.authorizationEndpoint && auth.tokenEndpoint) return { authorization_endpoint: auth.authorizationEndpoint, token_endpoint: auth.tokenEndpoint };
  const response = await fetch(`${authConfig().issuer.replace(/\/$/, '')}/.well-known/openid-configuration`);
  if (!response.ok) throw new Error('The sign-in provider could not be reached.');
  return await response.json() as Discovery;
}
function base64url(bytes: Uint8Array) { return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
async function signIn() {
  const auth = authConfig(); const provider = await discovery();
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const state = base64url(crypto.getRandomValues(new Uint8Array(24)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const redirectUri = auth.redirectUri ?? new URL('/', location.origin).href;
  sessionStorage.setItem('catalogue-pkce', JSON.stringify({ verifier, state, redirectUri, createdAt: Date.now() }));
  const url = new URL(provider.authorization_endpoint);
  url.search = new URLSearchParams({ response_type: 'code', client_id: auth.clientId, redirect_uri: redirectUri, scope: `openid ${auth.scope}`, state, code_challenge: challenge, code_challenge_method: 'S256' }).toString();
  location.assign(url);
}
function signOut(reason = 'Signed out of the catalogue administrator.', explicit = false) {
  if (explicit && !confirmDiscardReview()) return;
  accessToken = ''; etag = ''; clearTimeout(expiryTimer); sessionStorage.removeItem('catalogue-pkce');
  if (!explicit && revisionReview) {
    message(`${reason} Your draft is still visible for reference.`);
    updateWriteAvailability();
    return;
  }
  discardReview();
  message(reason); render();
  const auth = config.auth;
  if (explicit && auth?.logoutEndpoint) {
    const url = new URL(auth.logoutEndpoint);
    url.searchParams.set('client_id', auth.clientId);
    url.searchParams.set('logout_uri', new URL('/', location.origin).href);
    location.assign(url);
  }
}
async function finishSignIn() {
  const query = new URLSearchParams(location.search);
  if (!query.has('code') && !query.has('error')) return;
  const saved = sessionStorage.getItem('catalogue-pkce'); sessionStorage.removeItem('catalogue-pkce');
  history.replaceState(null, '', `${location.pathname}#/admin`);
  if (query.has('error')) throw new Error(query.get('error_description') ?? 'Sign-in was not completed.');
  if (!saved) throw new Error('The sign-in request expired. Please sign in again.');
  const flow = JSON.parse(saved) as { verifier: string; state: string; redirectUri: string; createdAt: number };
  if (flow.state !== query.get('state') || Date.now() - flow.createdAt > 10 * 60 * 1000) throw new Error('The sign-in request could not be verified. Please sign in again.');
  const provider = await discovery();
  const response = await fetch(provider.token_endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: authConfig().clientId, code: query.get('code')!, redirect_uri: flow.redirectUri, code_verifier: flow.verifier })
  });
  if (!response.ok) throw new Error('The sign-in code could not be exchanged. Please sign in again.');
  const token = await response.json() as { access_token?: string; token_type?: string; expires_in?: number };
  if (!token.access_token || token.token_type?.toLowerCase() !== 'bearer') throw new Error('The sign-in provider returned an invalid token response.');
  accessToken = token.access_token;
  const seconds = Number.isFinite(token.expires_in) ? Math.max(1, Math.min(token.expires_in!, 86400)) : 3600;
  expiryTimer = setTimeout(() => signOut('Your administrator session expired. Please sign in again.'), seconds * 1000);
  await reloadAdmin(); message('Signed in. Catalogue changes are checked before they are saved.');
}
class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }
async function api(path: string, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers); headers.set('Authorization', `Bearer ${accessToken}`);
  const response = await fetch(`${config.apiBaseUrl.replace(/\/$/, '')}${path}`, { ...options, headers, cache: 'no-store' });
  if (!response.ok) {
    let text = `Request failed (${response.status}).`;
    try { const body = await response.json() as { error?: string; message?: string }; text = typeof body.error === 'string' ? body.error : body.message ?? text; } catch { /* retain useful HTTP status */ }
    if (response.status === 401) { accessToken = ''; etag = ''; }
    throw new ApiError(response.status, text);
  }
  return response;
}
async function fetchAdminSnapshot(): Promise<Snapshot> {
  const response = await api('/api/catalogue'); const snapshot = await response.json() as Snapshot;
  const revision = response.headers.get('ETag') ?? snapshot.etag;
  if (!revision) throw new Error('The API did not provide a catalogue revision.');
  return { catalogue: snapshot.catalogue, etag: revision };
}
function applySnapshot(snapshot: Snapshot) {
  catalogue = snapshot.catalogue;
  etag = snapshot.etag;
}
async function reloadAdmin() { applySnapshot(await fetchAdminSnapshot()); }
function writeBlocked() {
  return !accessToken || writePending || reviewLoading || Boolean(revisionReview && !revisionReview.acknowledged);
}
function writeButton(button: HTMLButtonElement) {
  button.dataset.catalogueWrite = '';
  button.disabled = writeBlocked();
  return button;
}
function updateWriteAvailability() {
  for (const button of app.querySelectorAll<HTMLButtonElement>('[data-catalogue-write]')) button.disabled = writeBlocked();
  const reload = app.querySelector<HTMLButtonElement>('#reload-revision');
  if (reload) reload.disabled = !accessToken || writePending || reviewLoading;
}
async function write(path: string, payload: Command | { versionId: string }, success: string) {
  if (writeBlocked()) return;
  writePending = true;
  updateWriteAvailability();
  const token = accessToken;
  try {
    const response = await api(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'If-Match': revisionReview?.latest?.etag ?? etag }, body: JSON.stringify(payload) });
    const snapshot = await response.json() as Snapshot;
    if (accessToken !== token) return;
    setRevisionReview(undefined);
    applySnapshot({ catalogue: snapshot.catalogue, etag: response.headers.get('ETag') ?? snapshot.etag });
    message(success); render();
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && accessToken === token && location.hash === '#/admin') {
      setRevisionReview({ acknowledged: false });
      renderRevisionReview();
      message(`${error.message} Your form values are preserved. Use “Reload latest revision” to review and retry.`, 'conflict');
    } else message(errorMessage(error), 'error');
  } finally {
    writePending = false;
    updateWriteAvailability();
  }
}
function commit(command: Command) { return write('/api/commands', command, 'Saved. The public catalogue is updated.'); }
function installSubmit(form: HTMLFormElement, operation: () => Promise<void>) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!writeBlocked()) void operation().catch(error => message(errorMessage(error), 'error'));
  });
}
function warnBeforeUnload(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = ''; }
function setRevisionReview(review: typeof revisionReview) {
  revisionReview = review;
  if (review) window.addEventListener('beforeunload', warnBeforeUnload);
  else window.removeEventListener('beforeunload', warnBeforeUnload);
}
function confirmDiscardReview() {
  return !revisionReview || confirm('Discard your unsaved catalogue form values?');
}
function discardReview() {
  if (!revisionReview) return;
  if (revisionReview.latest) applySnapshot(revisionReview.latest);
  else etag = '';
  setRevisionReview(undefined);
}
type CatalogueRecord = Book | Collection | NamedEntry;
function describeRecord(record: CatalogueRecord | undefined, snapshot: Catalogue) {
  if (!record) return 'No record';
  if ('name' in record) return record.name;
  const owner = named(snapshot.owners, record.ownerId);
  if ('authorId' in record) {
    const author = named(snapshot.authors, record.authorId);
    const genres = record.genreIds.map(id => named(snapshot.genres, id)).join(', ');
    return [record.title, `Owner: ${owner}`, `Author: ${author}`, `Genres: ${genres || 'None'}`].join(' · ');
  }
  const titles = new Map(snapshot.books.map(book => [book.id, book.title]));
  return [record.title, record.description, `Owner: ${owner}`, `Books: ${record.bookIds.map(id => titles.get(id) ?? id).join(', ')}`].filter(Boolean).join(' · ');
}
function listRevisionChanges(latest: Catalogue) {
  const changes = el('ul');
  const kinds = { books: 'Book', collections: 'Collection', owners: 'Owner', authors: 'Author', genres: 'Genre' } as const;
  for (const [key, label] of Object.entries(kinds) as [keyof typeof kinds, string][]) {
    const previous = new Map<string, CatalogueRecord>(catalogue[key].map(record => [record.id, record]));
    const current = new Map<string, CatalogueRecord>(latest[key].map(record => [record.id, record]));
    for (const id of new Set([...previous.keys(), ...current.keys()])) {
      const before = previous.get(id);
      const after = current.get(id);
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      const item = el('li');
      item.append(el('strong', `${label} ${id}`), el('p', `Previously loaded: ${describeRecord(before, catalogue)}`), el('p', `Current: ${describeRecord(after, latest)}`));
      changes.append(item);
    }
  }
  return changes.childElementCount ? changes : el('p', 'The new revision contains no changes to catalogue records.');
}
function renderRevisionReview() {
  const panel = app.querySelector<HTMLElement>('#revision-review');
  if (!panel) return;
  panel.replaceChildren();
  panel.hidden = !revisionReview;
  if (!revisionReview) return;

  const review = revisionReview;
  const title = el('h2', 'Review catalogue changes'); title.id = 'revision-review-title';
  panel.append(title);
  if (review.latest) {
    panel.append(el('p', 'Compare the current catalogue values with your forms below. You can still edit your form before saving.'), listRevisionChanges(review.latest.catalogue));
    const checkbox = el('input'); checkbox.type = 'checkbox'; checkbox.checked = review.acknowledged; checkbox.disabled = !accessToken;
    checkbox.style.width = 'auto';
    const label = el('label'); label.append(checkbox, ' I reviewed the current catalogue changes.');
    checkbox.addEventListener('change', () => { review.acknowledged = checkbox.checked; updateWriteAvailability(); });
    panel.append(label);
  } else {
    panel.append(el('p', 'Reload the latest revision to compare changes with your draft.'));
  }
  panel.append(action('Discard draft and reload', () => {
    if (!confirmDiscardReview()) return;
    discardReview(); notice.hidden = true; render();
  }));
}
async function reviewLatestRevision() {
  const token = accessToken;
  reviewLoading = true;
  updateWriteAvailability();
  try {
    const latest = await fetchAdminSnapshot();
    if (accessToken !== token || location.hash !== '#/admin') return;
    if (!revisionReview && latest.etag === etag) { message('You are viewing the latest catalogue revision.'); return; }
    setRevisionReview({ latest, acknowledged: false });
    renderRevisionReview();
    message('Latest revision loaded. Review the changes before you save.');
  } finally {
    reviewLoading = false;
    updateWriteAvailability();
  }
}
function heading(title: string, description?: string) {
  app.append(el('h1', title)); if (description) app.append(el('p', description));
}

function renderHome() {
  heading('Welcome to the Library', 'The Churchill Library houses books from all our family members. Explore our books using the provided search and filters.');
  const count = el('p', `${catalogue.books.length} books in our shared collection`, 'muted'); count.dataset.testid = 'catalogue-count'; app.append(count);
  const filters = el('div', undefined, 'filters'); const search = input('search-title', '', false); search.type = 'search'; search.placeholder = 'Search by title…';
  const searchField = field('Search by title', search); searchField.classList.add('search');
  const owner = select('filter-owner', catalogue.owners, 'All Owners');
  const author = select('filter-author', catalogue.authors, 'All Authors');
  const genre = select('filter-genre', catalogue.genres, 'All Genres');
  filters.append(searchField, field('Owner', owner), field('Author', author), field('Genre', genre)); app.append(filters);
  const tableWrap = el('div', undefined, 'table-wrap'); const table = el('table'); table.setAttribute('aria-label', 'Library books');
  const thead = el('thead'); const tr = el('tr'); for (const label of ['Owner', 'Title', 'Author', 'Genres']) tr.append(el('th', label)); thead.append(tr);
  const tbody = el('tbody'); table.append(thead, tbody); tableWrap.append(table); app.append(tableWrap);
  const pageInfo = el('span'); let page = 1;
  const previous = action('Previous', () => { page--; draw(); }); const next = action('Next', () => { page++; draw(); });
  const pagination = el('div', undefined, 'pagination'); pagination.append(previous, pageInfo, next); app.append(pagination);
  function draw() {
    const books = catalogue.books.filter(book => book.title.toLocaleLowerCase().includes(search.value.toLocaleLowerCase()) && (!owner.value || book.ownerId === owner.value) && (!author.value || book.authorId === author.value) && (!genre.value || book.genreIds.includes(genre.value)));
    const pages = Math.max(1, Math.ceil(books.length / 10)); page = Math.min(Math.max(1, page), pages); tbody.replaceChildren();
    for (const book of books.slice((page - 1) * 10, page * 10)) {
      const row = el('tr'); row.dataset.bookId = book.id;
      for (const value of [named(catalogue.owners, book.ownerId), book.title, named(catalogue.authors, book.authorId), book.genreIds.map(id => named(catalogue.genres, id)).join(', ')]) row.append(el('td', value));
      tbody.append(row);
    }
    if (!books.length) { const row = el('tr'); const cell = el('td', 'No books match these filters.'); cell.colSpan = 4; row.append(cell); tbody.append(row); }
    pageInfo.textContent = `${books.length} books · Page ${page} of ${pages}`; previous.disabled = page === 1; next.disabled = page === pages;
  }
  for (const control of [search, owner, author, genre]) control.addEventListener(control === search ? 'input' : 'change', () => { page = 1; draw(); });
  draw();
}
function renderCollections() {
  heading('Collections', 'Explore our family reading Collections through the curated lists below.');
  const owner = select('collection-filter-owner', catalogue.owners.filter(entry => catalogue.collections.some(collection => collection.ownerId === entry.id)), 'All Owners');
  app.append(field('Collection owner', owner)); const list = el('div', undefined, 'collection-list'); app.append(list);
  function draw() {
    list.replaceChildren();
    for (const collection of catalogue.collections.filter(item => !owner.value || item.ownerId === owner.value)) {
      const card = el('a', undefined, 'collection-card'); card.href = `#/collections/${encodeURIComponent(collection.id)}`;
      card.append(el('h2', collection.title), el('p', collection.description));
      const bottom = el('div', undefined, 'card-bottom'); bottom.append(el('span', summary(collection)), el('span', named(catalogue.owners, collection.ownerId), 'muted')); card.append(bottom); list.append(card);
    }
    if (!list.children.length) list.append(el('p', 'No collections match this owner.'));
  }
  owner.addEventListener('change', draw); draw();
}
function renderCollection(id: string) {
  const collection = catalogue.collections.find(item => item.id === id);
  if (!collection) { heading('Collection not found'); return; }
  const back = el('a', '← All collections'); back.href = '#/collections'; app.append(back, el('p', named(catalogue.owners, collection.ownerId), 'eyebrow'));
  heading(collection.title, collection.description); app.append(el('p', summary(collection), 'muted'));
  const list = el('ul', undefined, 'collection-books');
  for (const id of collection.bookIds) {
    const book = catalogue.books.find(item => item.id === id); if (!book) continue;
    const item = el('li'); item.append(el('strong', book.title), el('p', `by ${named(catalogue.authors, book.authorId)}`, 'muted'));
    const chips = el('div', undefined, 'chips'); for (const genreId of book.genreIds) chips.append(el('span', named(catalogue.genres, genreId), 'chip'));
    item.append(chips); list.append(item);
  }
  app.append(list);
}
function renderBookEditor() {
  const panel = el('section', undefined, 'panel'); panel.setAttribute('aria-labelledby', 'book-editor-title'); panel.append(el('h2', 'Books'));
  panel.querySelector('h2')!.id = 'book-editor-title';
  const picker = select('book-choice', catalogue.books.map(book => ({ id: book.id, name: book.title })), 'Create a new book');
  const form = el('form'); const title = input('book-title'); title.minLength = 4; title.maxLength = 200;
  const owner = select('book-owner', catalogue.owners, 'Choose an owner'); owner.required = true;
  const author = select('book-author', catalogue.authors, 'Choose an author'); author.required = true;
  const genres = select('book-genres', catalogue.genres); genres.multiple = true;
  const save = el('button', 'Save book', 'primary'); save.type = 'submit';
  const remove = action('Delete book', async () => { if (picker.value && confirm('Delete this book? Books used by a collection must be removed from the collection first.')) await commit({ type: 'book.delete', id: picker.value }); }, 'danger'); remove.hidden = true;
  const actions = el('div', undefined, 'actions'); actions.append(writeButton(save), writeButton(remove));
  form.append(field('Book title', title), field('Book owner', owner), field('Book author', author), field('Book genres', genres), actions);
  panel.append(field('Book to edit', picker), form);
  picker.addEventListener('change', () => {
    const book = catalogue.books.find(item => item.id === picker.value); title.value = book?.title ?? ''; owner.value = book?.ownerId ?? ''; author.value = book?.authorId ?? ''; choose(genres, book?.genreIds ?? []); remove.hidden = !book;
  });
  installSubmit(form, () => commit({ type: picker.value ? 'book.update' : 'book.create', book: { id: picker.value || crypto.randomUUID(), title: title.value.trim(), ownerId: owner.value, authorId: author.value, genreIds: selected(genres) } }));
  return panel;
}
function renderCollectionEditor() {
  const panel = el('section', undefined, 'panel'); panel.setAttribute('aria-labelledby', 'collection-editor-title'); const h = el('h2', 'Collections'); h.id = 'collection-editor-title'; panel.append(h);
  const picker = select('collection-choice', catalogue.collections.map(collection => ({ id: collection.id, name: collection.title })), 'Create a new collection');
  const form = el('form'); const title = input('collection-title'); title.maxLength = 200;
  const description = el('textarea'); description.id = 'collection-description'; description.maxLength = 4000; description.rows = 3;
  const owner = select('collection-owner', catalogue.owners, 'Choose an owner'); owner.required = true;
  const books = select('collection-books', catalogue.books.map(book => ({ id: book.id, name: `${book.title} — ${named(catalogue.owners, book.ownerId)}` }))); books.multiple = true; books.required = true; books.size = 7;
  const save = el('button', 'Save collection', 'primary'); save.type = 'submit';
  const remove = action('Delete collection', async () => { if (picker.value && confirm('Delete this collection? Its books will remain in the library.')) await commit({ type: 'collection.delete', id: picker.value }); }, 'danger'); remove.hidden = true;
  const actions = el('div', undefined, 'actions'); actions.append(writeButton(save), writeButton(remove));
  form.append(field('Collection title', title), field('Description', description), field('Collection owner', owner), field('Collection books', books), el('p', 'Books may belong to any family member. Hold Ctrl or Command to select multiple books.', 'muted'), actions);
  panel.append(field('Collection to edit', picker), form);
  picker.addEventListener('change', () => {
    const collection = catalogue.collections.find(item => item.id === picker.value); title.value = collection?.title ?? ''; description.value = collection?.description ?? ''; owner.value = collection?.ownerId ?? ''; choose(books, collection?.bookIds ?? []); remove.hidden = !collection;
  });
  installSubmit(form, () => commit({ type: picker.value ? 'collection.update' : 'collection.create', collection: { id: picker.value || crypto.randomUUID(), title: title.value.trim(), description: description.value, ownerId: owner.value, bookIds: selected(books) } }));
  return panel;
}
function renderMetadataEditor() {
  const panel = el('section', undefined, 'panel'); const title = el('h2', 'Owners, authors & genres'); title.id = 'metadata-title'; panel.setAttribute('aria-labelledby', title.id); panel.append(title);
  const kind = select('metadata-kind', [{ id: 'owner', name: 'Owner' }, { id: 'author', name: 'Author' }, { id: 'genre', name: 'Genre' }]);
  const picker = select('metadata-choice', [], 'Create a new entry'); const name = input('metadata-name'); name.maxLength = 100;
  const form = el('form'); const save = el('button', 'Save entry', 'primary'); save.type = 'submit';
  const remove = action('Delete entry', async () => { if (picker.value && confirm('Delete this entry? Entries still used by books or collections cannot be removed.')) await commit({ type: `${kind.value}.delete`, id: picker.value } as Command); }, 'danger'); remove.hidden = true;
  const actions = el('div', undefined, 'actions'); actions.append(writeButton(save), writeButton(remove));
  form.append(field('Entry name', name), actions); panel.append(field('Entry type', kind), field('Entry to edit', picker), form);
  const entries = () => kind.value === 'owner' ? catalogue.owners : kind.value === 'author' ? catalogue.authors : catalogue.genres;
  function reset() {
    const replacement = select('metadata-choice', entries(), 'Create a new entry'); picker.replaceChildren(...replacement.childNodes); name.value = ''; remove.hidden = true;
  }
  kind.addEventListener('change', reset); picker.addEventListener('change', () => { name.value = entries().find(item => item.id === picker.value)?.name ?? ''; remove.hidden = !picker.value; }); reset();
  installSubmit(form, () => commit({ type: `${kind.value}.${picker.value ? 'update' : 'create'}`, entry: { id: picker.value || crypto.randomUUID(), name: name.value.trim() } } as Command));
  return panel;
}
function renderHistory() {
  const panel = el('section', undefined, 'panel'); const title = el('h2', 'Snapshot history'); title.id = 'history-title'; panel.setAttribute('aria-labelledby', title.id); panel.append(title, el('p', 'Restoring an earlier snapshot saves a new revision. Existing history remains available.', 'muted'));
  const list = el('ul', undefined, 'history-list');
  panel.append(action('Load snapshot history', async () => {
    const response = await api('/api/history'); const payload = await response.json() as Version[] | { versions: Version[] };
    const versions = Array.isArray(payload) ? payload : payload.versions; list.replaceChildren();
    for (const version of versions) {
      const item = el('li'); const detail = el('span'); detail.append(el('span', `${new Date(version.lastModified).toLocaleString()}${version.isLatest ? ' · current' : ''}`), el('br'), el('code', version.id)); item.append(detail);
      if (!version.isLatest) item.append(writeButton(action('Restore snapshot', async () => {
        if (!confirm('Restore this snapshot as the current catalogue? This changes the public catalogue.')) return;
        await write('/api/restore', { versionId: version.id }, 'Snapshot restored as a new revision.');
      })));
      list.append(item);
    }
    if (!versions.length) list.append(el('li', 'No snapshots are available.'));
  }), list);
  return panel;
}
function renderAdmin() {
  heading('Catalogue administration');
  if (!accessToken) {
    app.append(el('p', 'Sign in with an approved administrator account to edit the family catalogue.'), action('Sign in as administrator', signIn, 'primary'));
    return;
  }
  if (!etag) {
    app.append(el('p', 'Loading the current catalogue revision…'));
    if (!adminLoading) { adminLoading = true; void reloadAdmin().then(render).catch(error => message(errorMessage(error), 'error')).finally(() => { adminLoading = false; }); }
    return;
  }
  app.append(el('p', 'Changes are saved only if the catalogue has not changed since this revision was loaded.', 'muted'));
  const reload = action('Reload latest revision', reviewLatestRevision); reload.id = 'reload-revision';
  const review = el('section', undefined, 'panel'); review.id = 'revision-review'; review.setAttribute('aria-labelledby', 'revision-review-title');
  app.append(reload, review);
  const grid = el('div', undefined, 'admin-grid'); grid.append(renderBookEditor(), renderCollectionEditor(), renderMetadataEditor(), renderHistory()); app.append(grid);
  renderRevisionReview();
  updateWriteAvailability();
}
function render() {
  app.replaceChildren(); sessionActions.replaceChildren();
  if (accessToken) sessionActions.append(action('Sign out', () => signOut(undefined, true)));
  const route = location.hash.slice(1) || '/';
  if (route === '/admin') renderAdmin();
  else if (route.startsWith('/collections/')) renderCollection(decodeURIComponent(route.slice('/collections/'.length)));
  else if (route === '/collections') renderCollections();
  else renderHome();
}
function navigate() {
  if (revisionReview) {
    if (location.hash === '#/admin') return;
    if (!confirmDiscardReview()) {
      history.replaceState(history.state, '', '#/admin');
      return;
    }
    discardReview(); notice.hidden = true;
  }
  render();
}
async function start() {
  const [dataResponse, configResponse] = await Promise.all([fetch('/catalogue.json', { cache: 'no-store' }), fetch('/config.json', { cache: 'no-store' })]);
  if (!dataResponse.ok) throw new Error('The catalogue could not be loaded. Please try again.');
  catalogue = await dataResponse.json() as Catalogue;
  if (catalogue.schemaVersion !== 1) throw new Error('This catalogue format is not supported.');
  config = configResponse.ok ? await configResponse.json() as Config : { apiBaseUrl: '' };
  try { await finishSignIn(); } catch (error) { message(errorMessage(error), 'error'); }
  render(); window.addEventListener('hashchange', navigate);
}
void start().catch(error => { app.replaceChildren(el('h1', 'Catalogue unavailable'), el('p', errorMessage(error)), action('Try again', () => location.reload())); });
