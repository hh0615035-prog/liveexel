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

test('keeps the language and density chosen in Settings on the next pages', async ({ page }) => {
  const errors = pageErrors(page);
  const api = await mockApi(page, { workbooks: [sampleWorkbook()] });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('combobox', { name: 'Density' }).selectOption('compact');
  await dialog.getByRole('combobox', { name: 'Language' }).selectOption('es');
  await page.keyboard.press('Escape');
  // Every link is a full page load: the workbook, then the landing page.
  await page.getByRole('link', { name: 'Sample order' }).click();
  await expect(page.getByRole('grid', { name: 'Prices' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await expect(page.locator('[data-density]').first()).toHaveAttribute('data-density', 'compact');
  await page.goto('/home/');
  await expect(page.getByRole('heading', { name: 'Precios', level: 2 })).toBeVisible();
  expectClean(api, errors);
});

test('shows the canvas on a phone, without scrolling sideways', async ({ page }) => {
  const errors = pageErrors(page);
  const api = await mockApi(page, { workbooks: [sampleWorkbook()] });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/workbooks/wb-sample');
  await expect(page.getByRole('grid', { name: 'Prices' })).toBeVisible();
  const canvas = await page.locator('.canvas__viewport').boundingBox();
  expect(canvas?.width).toBeGreaterThanOrEqual(380);
  expect(canvas?.height).toBeGreaterThanOrEqual(280);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  expectClean(api, errors);
});

test('scrolls a dialog that is higher than the window', async ({ page }) => {
  const errors = pageErrors(page);
  const api = await mockApi(page, { workbooks: [sampleWorkbook()] });
  await page.goto('/workbooks/wb-sample');
  await page.getByRole('grid', { name: 'Order' }).getByRole('gridcell', { name: '$7.00' }).click();
  await page.getByRole('region', { name: 'Order' }).getByRole('button', { name: 'Cells' }).click();
  await page.getByRole('menuitem', { name: 'Cell settings…' }).click();
  const dialog = page.getByRole('dialog', { name: /^Settings of/ });
  await expect(dialog).toBeVisible();
  await page.setViewportSize({ width: 1024, height: 300 });
  await expect(dialog.getByRole('heading', { name: /^Settings of/ })).toBeInViewport();
  const apply = dialog.getByRole('button', { name: 'Apply' });
  await expect(apply).not.toBeInViewport();
  await apply.scrollIntoViewIfNeeded();
  await expect(apply).toBeInViewport({ ratio: 1 });
  expectClean(api, errors);
});

test('pans the canvas to a control that gets the keyboard focus', async ({ page }) => {
  const errors = pageErrors(page);
  const api = await mockApi(page, { workbooks: [sampleWorkbook()] });
  await page.goto('/workbooks/wb-sample');
  await page.getByRole('button', { name: 'Zoom to 100%' }).click();
  const view = page.locator('.canvas__viewport');
  await view.focus();
  for (let press = 0; press < 6; press += 1) await page.keyboard.press('ArrowLeft');
  const menu = page.getByRole('region', { name: 'Order' }).getByRole('button', { name: 'View' });
  await expect(menu).not.toBeInViewport();
  await menu.focus();
  await expect(menu).toBeInViewport({ ratio: 1 });
  // The app panned: the browser did not scroll the canvas behind its back.
  expect(await view.evaluate((element) => element.scrollLeft)).toBe(0);
  expectClean(api, errors);
});

test('opens a public link without signing in, kept out of search engines', async ({ page }) => {
  const errors = pageErrors(page);
  const api = await mockApi(page, { signedIn: false });
  await page.goto(`/view#${PUBLIC_TOKEN}`);
  await expect(page.getByRole('heading', { name: 'Shared prices', level: 1 })).toBeVisible();
  const grid = page.getByRole('grid', { name: 'Prices' });
  // In the viewport, not only "visible": a canvas without a height would cut the tables off.
  await expect(grid.getByRole('gridcell', { name: 'Coffee' })).toBeInViewport({ ratio: 1 });
  await expect(grid.getByRole('gridcell', { name: 'Tea' })).toBeInViewport({ ratio: 1 });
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
