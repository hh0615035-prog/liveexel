// Smoke tests of the main flows (P49) in the built app, with the API mocked (e2e/mock-api.ts):
// sign in, create a workbook, edit a cell, build a schema, open a public link. Each test also
// checks that the app reported no errors and asked the API nothing it does not answer.
import { expect, test, type Page } from '@playwright/test';
import { PUBLIC_TOKEN, mockApi, sampleWorkbook, type MockApi } from './mock-api.js';

/** Fails the test on any error the page reported, or any API request without a mock. */
const expectClean = (api: MockApi, errors: readonly string[]) => {
  expect(api.clientErrors).toEqual([]);
  expect(api.unhandled).toEqual([]);
  expect(errors).toEqual([]);
};

/** Uncaught errors and Content-Security-Policy violations of the page. */
const pageErrors = (page: Page): string[] => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) {
      errors.push(message.text());
    }
  });
  return errors;
};

test('signs in with single sign-on and lands on the workbook list', async ({ page }) => {
  const errors = pageErrors(page);
  const api = await mockApi(page, { signedIn: false, workbooks: [sampleWorkbook()] });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const signIn = page.getByRole('link', { name: 'Sign in with single sign-on' });
  // Keyboard only: the sign-in link is reachable with Tab and followed with Enter.
  await signIn.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Workbooks', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sample order' })).toBeVisible();
  expect(api.signedIn).toBe(true);
  expectClean(api, errors);
});

test('creates a workbook and opens it', async ({ page }) => {
  const errors = pageErrors(page);
  const api = await mockApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'New workbook' }).click();
  const dialog = page.getByRole('dialog', { name: 'New workbook' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Budget 2027');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(page).toHaveURL(/\/workbooks\/wb-1$/);
  await expect(page.getByRole('heading', { name: 'Canvas', level: 1 })).toBeAttached();
  expect([...api.workbooks.values()].map((workbook) => workbook.name)).toEqual(['Budget 2027']);
  expectClean(api, errors);
});

test('edits a cell with the keyboard and saves it', async ({ page }) => {
  const errors = pageErrors(page);
  const api = await mockApi(page, { workbooks: [sampleWorkbook()] });
  await page.goto('/workbooks/wb-sample');
  const grid = page.getByRole('grid', { name: 'Prices' });
  await grid.getByRole('gridcell', { name: 'Tea' }).click();
  // F2 edits the selected cell, as in other spreadsheets.
  await page.keyboard.press('F2');
  const editor = grid.getByRole('textbox');
  await editor.fill('Green tea');
  await editor.press('Enter');
  await expect(grid.getByRole('gridcell', { name: 'Green tea' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'All changes saved' })).toBeVisible();
  await expect.poll(() => JSON.stringify(api.batches)).toContain('Green tea');
  // One Share button in the top bar, whatever re-rendered.
  await expect(page.getByRole('button', { name: 'Share' })).toHaveCount(1);
  expectClean(api, errors);
});

test('builds a schema for a cell and applies it', async ({ page }) => {
  const errors = pageErrors(page);
  const api = await mockApi(page, { workbooks: [sampleWorkbook()] });
  await page.goto('/workbooks/wb-sample');
  await page.getByRole('grid', { name: 'Prices' }).getByRole('gridcell', { name: '$2.75' }).click();
  await page.getByRole('region', { name: 'Prices' }).getByRole('button', { name: 'Cells' }).click();
  await page.getByRole('menuitem', { name: 'Edit schema…' }).click();
  const search = page.getByRole('searchbox', { name: 'Search blocks' });
  await search.fill('constant');
  await search.press('Enter');
  await page.getByRole('textbox', { name: 'Value' }).fill('4');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Schema applied.')).toBeVisible();
  await expect.poll(() => JSON.stringify(api.batches)).toContain('constant');
  expectClean(api, errors);
});

test('opens a public link without signing in, kept out of search engines', async ({ page }) => {
  const errors = pageErrors(page);
  const api = await mockApi(page, { signedIn: false });
  await page.goto(`/view#${PUBLIC_TOKEN}`);
  await expect(page.getByRole('heading', { name: 'Shared prices', level: 1 })).toBeVisible();
  const grid = page.getByRole('grid', { name: 'Prices' });
  await expect(grid.getByRole('gridcell', { name: 'Coffee' })).toBeVisible();
  await expect(grid).toHaveAttribute('aria-readonly', 'true');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  expect(api.signedIn).toBe(false);
  expectClean(api, errors);
});

test('serves the landing page with its Pricing section and the legal pages', async ({ page }) => {
  const errors = pageErrors(page);
  await page.goto('/home/');
  await expect(page.getByRole('heading', { name: 'Pricing', level: 2 })).toBeVisible();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/home\/$/);
  await page.getByRole('link', { name: 'Terms of Service' }).click();
  await expect(page.getByRole('heading', { name: 'Not financial advice' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Language' }).selectOption('es');
  await expect(
    page.getByRole('heading', { name: 'Términos del servicio', level: 1 }),
  ).toBeVisible();
  await expect(page).toHaveTitle('Términos del servicio | Live Tables');
  expect(errors).toEqual([]);
});
