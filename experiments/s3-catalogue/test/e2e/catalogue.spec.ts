import { expect, test, type Page } from '@playwright/test';
import type { Catalogue } from '../../src/ports.js';

async function login(page: Page) {
  await page.goto('/#/admin');
  await page.getByRole('button', { name: 'Sign in as administrator' }).click();
  await page.getByLabel(/username/i).fill('admin');
  await page.getByLabel(/password/i).fill(process.env.LOCAL_ADMIN_PASSWORD ?? 'catalogue-local-only');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('heading', { name: 'Catalogue administration' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save book', exact: true })).toBeVisible();
}

async function save(page: Page, name: 'Save book' | 'Save collection' | 'Save entry') {
  const button = page.getByRole('button', { name, exact: true });
  const [response] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/commands' && response.request().method() === 'POST'),
    button.click(),
  ]);
  expect(response.ok()).toBe(true);
  await expect(button).toBeEnabled();
}

test('public catalogue and collections work without calling the administrative API', async ({ page }) => {
  const apiCalls: string[] = [];
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) apiCalls.push(request.url()); });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome to the Library' })).toBeVisible();
  await expect(page.getByTestId('catalogue-count')).toContainText('75 books');
  await page.getByLabel('Search by title').fill('Fahrenheit');
  await expect(page.getByRole('table', { name: 'Library books' })).toContainText('Fahrenheit 451');
  await expect(page.locator('.pagination')).toContainText('1 books');
  await page.getByLabel('Search by title').fill('');
  await page.getByLabel('Owner', { exact: true }).selectOption({ label: 'Penelope' });
  await expect(page.getByRole('table')).toContainText('Green Eggs');
  await page.getByRole('link', { name: 'Collections', exact: true }).click();
  await expect(page.locator('.collection-card')).toHaveCount(4);
  await page.locator('.collection-card').filter({ hasText: '2023 Reading Log' }).click();
  await expect(page.getByRole('heading', { name: '2023 Reading Log' })).toBeVisible();
  await expect(page.locator('.collection-books li')).toHaveCount(18);
  expect(apiCalls).toEqual([]);
});

test('administration rejects unauthenticated writes', async ({ request }) => {
  const response = await request.post('/api/commands', { data: { type: 'book.delete', id: '3' }, headers: { 'If-Match': '"anything"' } });
  expect(response.status()).toBe(401);
});

test('PKCE sign-in supports book and collection CRUD and safe text rendering', async ({ page, request }) => {
  await login(page);
  const suffix = crypto.randomUUID().slice(0, 8);
  const originalTitle = `A browser test book ${suffix}`;
  const updatedTitle = `Updated browser book ${suffix}`;
  const collectionTitle = `Browser reading list ${suffix}`;
  const bookPanel = page.getByRole('region', { name: 'Books', exact: true });
  const collectionPanel = page.getByRole('region', { name: 'Collections', exact: true });
  await bookPanel.getByLabel('Book title', { exact: true }).fill(originalTitle);
  await bookPanel.getByLabel('Book owner', { exact: true }).selectOption({ label: 'Courtney' });
  await bookPanel.getByLabel('Book author', { exact: true }).selectOption({ label: 'Stephen King' });
  await bookPanel.getByLabel('Book genres', { exact: true }).selectOption({ label: 'Fiction' });
  await save(page, 'Save book');
  await expect(page.getByRole('status')).toContainText('Saved.');
  await bookPanel.getByLabel('Book to edit', { exact: true }).selectOption({ label: originalTitle });
  await bookPanel.getByLabel('Book title', { exact: true }).fill(updatedTitle);
  await save(page, 'Save book');
  await expect(bookPanel.getByLabel('Book to edit', { exact: true }).locator('option')).toContainText([updatedTitle]);
  await collectionPanel.getByLabel('Collection title', { exact: true }).fill(collectionTitle);
  await collectionPanel.getByLabel('Description', { exact: true }).fill('<img src=x onerror="window.catalogueXss=true">');
  await collectionPanel.getByLabel('Collection owner', { exact: true }).selectOption({ label: 'Zach' });
  const payload = await (await request.get('/catalogue.json')).json() as Catalogue;
  const book = payload.books.find(entry => entry.title === updatedTitle)!;
  await collectionPanel.getByLabel('Collection books', { exact: true }).selectOption(book.id);
  await save(page, 'Save collection');
  await expect(collectionPanel.getByLabel('Collection to edit', { exact: true }).locator('option')).toContainText([collectionTitle]);
  await page.getByRole('link', { name: 'Collections', exact: true }).click();
  await page.locator('.collection-card').filter({ hasText: collectionTitle }).click();
  await expect(page.getByText('<img src=x onerror="window.catalogueXss=true">', { exact: true })).toBeVisible();
  await expect(page.locator('main img')).toHaveCount(0);
  await expect(page.getByText('Contains 1 book, from 1 author, spanning 1 genre', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Admin', exact: true }).click();
  await collectionPanel.getByLabel('Collection to edit', { exact: true }).selectOption({ label: collectionTitle });
  await collectionPanel.getByLabel('Description', { exact: true }).fill('An updated browser description');
  await save(page, 'Save collection');
  await collectionPanel.getByLabel('Collection to edit', { exact: true }).selectOption({ label: collectionTitle });
  page.once('dialog', dialog => dialog.accept());
  await collectionPanel.getByRole('button', { name: 'Delete collection', exact: true }).click();
  await expect(collectionPanel.getByLabel('Collection to edit', { exact: true }).locator('option')).not.toContainText([collectionTitle]);
  await bookPanel.getByLabel('Book to edit', { exact: true }).selectOption({ label: updatedTitle });
  page.once('dialog', dialog => dialog.accept());
  await bookPanel.getByRole('button', { name: 'Delete book', exact: true }).click();
  await expect(bookPanel.getByLabel('Book to edit', { exact: true }).locator('option')).not.toContainText([updatedTitle]);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign in as administrator' })).toBeVisible();
  expect(await page.evaluate(() => [...Object.values(localStorage), ...Object.values(sessionStorage)].some(value => typeof value === 'string' && value.includes('access_token')))).toBe(false);
});

test('a stale administrator edit preserves the form and allows explicit reload', async ({ browser, page }) => {
  const second = await browser.newPage();
  try {
    await login(page); await login(second);
    const suffix = crypto.randomUUID().slice(0, 8);
    const firstTitle = `First conflict book ${suffix}`;
    const staleTitle = `Stale conflict book ${suffix}`;
    for (const [editor, title] of [[page, firstTitle], [second, staleTitle]] as const) {
      await editor.getByLabel('Book title', { exact: true }).fill(title);
      await editor.getByLabel('Book owner', { exact: true }).selectOption({ label: 'Courtney' });
      await editor.getByLabel('Book author', { exact: true }).selectOption({ label: 'Stephen King' });
      await editor.getByLabel('Book genres', { exact: true }).selectOption({ label: 'Fiction' });
    }
    await save(page, 'Save book');
    await expect(page.getByRole('status')).toContainText('Saved.');
    await second.getByRole('button', { name: 'Save book', exact: true }).click();
    await expect(second.getByRole('alert')).toContainText('Your form values are preserved');
    await expect(second.getByLabel('Book title', { exact: true })).toHaveValue(staleTitle);
    await second.getByRole('button', { name: 'Reload latest revision', exact: true }).click();
    await expect(second.getByRole('status')).toContainText('Latest revision loaded.');
    await expect(second.getByLabel('Book title', { exact: true })).toHaveValue(staleTitle);
    await expect(second.getByRole('region', { name: 'Review catalogue changes' })).toContainText(firstTitle);
    await expect(second.getByRole('button', { name: 'Save book', exact: true })).toBeDisabled();
    await second.getByRole('checkbox', { name: 'I reviewed the current catalogue changes.' }).check();
    await save(second, 'Save book');
    await expect(second.getByRole('status')).toContainText('Saved.');
    for (const title of [firstTitle, staleTitle]) {
      await second.getByLabel('Book to edit', { exact: true }).selectOption({ label: title });
      second.once('dialog', dialog => dialog.accept());
      await second.getByRole('button', { name: 'Delete book', exact: true }).click();
      await expect(second.getByLabel('Book to edit', { exact: true }).locator('option')).not.toContainText([title]);
    }
  } finally { await second.close(); }
});

test('conflicting changes to the same book require review before saving the preserved draft', async ({ browser, page }) => {
  const second = await browser.newPage();
  try {
    await login(page);
    const suffix = crypto.randomUUID().slice(0, 8);
    const original = `Original conflict book ${suffix}`;
    const winner = `Current conflict book ${suffix}`;
    const draft = `Draft conflict book ${suffix}`;
    await page.getByLabel('Book title', { exact: true }).fill(original);
    await page.getByLabel('Book owner', { exact: true }).selectOption({ label: 'Courtney' });
    await page.getByLabel('Book author', { exact: true }).selectOption({ label: 'Stephen King' });
    await page.getByLabel('Book genres', { exact: true }).selectOption({ label: 'Fiction' });
    await save(page, 'Save book');
    await login(second);

    for (const [editor, title] of [[page, winner], [second, draft]] as const) {
      await editor.getByLabel('Book to edit', { exact: true }).selectOption({ label: original });
      await editor.getByLabel('Book title', { exact: true }).fill(title);
    }
    await save(page, 'Save book');
    const saveDraft = second.getByRole('button', { name: 'Save book', exact: true });
    await saveDraft.click();
    await expect(second.getByRole('alert')).toContainText('Your form values are preserved');
    await expect(saveDraft).toBeDisabled();
    await second.getByRole('button', { name: 'Reload latest revision', exact: true }).click();
    const review = second.getByRole('region', { name: 'Review catalogue changes' });
    await expect(review).toContainText(`Previously loaded: ${original}`);
    await expect(review).toContainText(`Current: ${winner}`);
    const draftInput = second.getByLabel('Book title', { exact: true });
    await expect(draftInput).toHaveValue(draft);
    await expect(saveDraft).toBeDisabled();

    second.once('dialog', async dialog => {
      expect(dialog.message()).toContain('Discard your unsaved catalogue form values?');
      await dialog.dismiss();
    });
    await second.getByRole('link', { name: 'Home', exact: true }).click();
    await expect(second).toHaveURL(/#\/admin$/);
    await expect(draftInput).toHaveValue(draft);

    await review.getByRole('checkbox', { name: 'I reviewed the current catalogue changes.' }).check();
    await save(second, 'Save book');
    await expect(review).toBeHidden();
    const picker = second.getByLabel('Book to edit', { exact: true });
    await picker.selectOption({ label: draft });
    second.once('dialog', dialog => dialog.accept());
    await second.getByRole('button', { name: 'Delete book', exact: true }).click();
    await expect(picker.locator('option')).not.toContainText([draft]);
  } finally { await second.close(); }
});

test('administrator can create, rename and delete an author entry', async ({ page }) => {
  await login(page);
  const panel = page.getByRole('region', { name: 'Owners, authors & genres', exact: true });
  const name = `Browser author ${crypto.randomUUID().slice(0, 8)}`;
  await panel.getByLabel('Entry type', { exact: true }).selectOption('author');
  await expect(panel.getByLabel('Entry to edit', { exact: true })).toHaveValue('');
  await panel.getByLabel('Entry name', { exact: true }).fill(name);
  await save(page, 'Save entry');
  await panel.getByLabel('Entry type', { exact: true }).selectOption('author');
  await panel.getByLabel('Entry to edit', { exact: true }).selectOption({ label: name });
  await panel.getByLabel('Entry name', { exact: true }).fill(`${name} renamed`);
  await save(page, 'Save entry');
  await panel.getByLabel('Entry type', { exact: true }).selectOption('author');
  await panel.getByLabel('Entry to edit', { exact: true }).selectOption({ label: `${name} renamed` });
  page.once('dialog', dialog => dialog.accept());
  await panel.getByRole('button', { name: 'Delete entry', exact: true }).click();
  await expect(panel.getByLabel('Entry to edit', { exact: true }).locator('option')).not.toContainText([`${name} renamed`]);
});

test('restoring a snapshot publishes a new revision and preserves history', async ({ page, request }) => {
  await login(page);
  const history = page.getByRole('region', { name: 'Snapshot history', exact: true });
  await history.getByRole('button', { name: 'Load snapshot history', exact: true }).click();
  const originalVersion = await history.locator('li').filter({ hasText: '· current' }).locator('code').textContent();
  expect(originalVersion).toBeTruthy();
  const before = await (await request.get('/catalogue.json')).json() as Catalogue;
  const name = `Temporary restore owner ${crypto.randomUUID().slice(0, 8)}`;
  const metadata = page.getByRole('region', { name: 'Owners, authors & genres', exact: true });
  await metadata.getByLabel('Entry type', { exact: true }).selectOption('owner');
  await metadata.getByLabel('Entry name', { exact: true }).fill(name);
  await save(page, 'Save entry');
  await expect(page.getByRole('status')).toContainText('Saved.');
  await history.getByRole('button', { name: 'Load snapshot history', exact: true }).click();
  page.once('dialog', dialog => dialog.accept());
  await history.locator('li').filter({ hasText: originalVersion! }).getByRole('button', { name: 'Restore snapshot', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Snapshot restored as a new revision.');
  const after = await (await request.get('/catalogue.json')).json() as Catalogue;
  expect(after.owners).toEqual(before.owners);
  expect(after.books).toEqual(before.books);
  expect(after.revision).not.toBe(before.revision);
  await history.getByRole('button', { name: 'Load snapshot history', exact: true }).click();
  await expect(history.locator('li').filter({ hasText: originalVersion! })).toBeVisible();
});
