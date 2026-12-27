import { test, expect, PASTA, SOUP } from './fixtures';

/** Cheap browser-level checks around the main guest flow. */

test('recipes page lists the library and search filters it', async ({ page }) => {
  await page.goto('/recipes');
  await expect(page.getByRole('heading', { name: 'Choose recipes' })).toBeVisible();
  await expect(page.getByText(PASTA.title).first()).toBeVisible();
  await expect(page.getByText(SOUP.title).first()).toBeVisible();

  await page.getByLabel('Search recipes').fill('lentil');
  await expect(page.getByText(SOUP.title).first()).toBeVisible();
  await expect(page.getByText(PASTA.title)).toHaveCount(0);
});

test('planner cannot generate a grocery list from an empty week', async ({ page }) => {
  await page.goto('/planner');
  await expect(page.getByRole('heading', { name: 'Plan your week' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Generate grocery list' })).toBeDisabled();
});

test('grocery index starts empty for a fresh guest', async ({ page }) => {
  await page.goto('/grocery');
  await expect(page.getByRole('heading', { name: /Shop for what.s missing/ })).toBeVisible();
  await expect(page.getByText('No grocery lists yet')).toBeVisible();
});
