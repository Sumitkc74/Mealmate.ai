import { test, expect, PASTA } from './fixtures';

/**
 * The core guest journey in a real browser: stock the pantry, open a
 * recipe that uses it, put the recipe in today's dinner box, then make
 * the grocery list and check the pantry item is marked instead of
 * listed as still to buy. Guest data is localStorage-only, so the last
 * step reloads and expects everything to still be there.
 */
test('guest: pantry -> recipe -> planner -> grocery', async ({ page }) => {
  // 1. Pantry: add pasta as a guest (no sign-in anywhere in this suite).
  await page.goto('/pantry');
  await expect(page.getByRole('heading', { name: 'Pantry & preferences' })).toBeVisible();
  await expect(page.getByText('trying MealMate as a guest')).toBeVisible();

  await page.getByLabel('Ingredient name').fill('pasta');
  await page.getByLabel('Quantity', { exact: true }).fill('500');
  await page.getByLabel('Unit', { exact: true }).fill('g');
  await page
    .getByRole('region', { name: 'In your pantry' })
    .getByRole('button', { name: '+ Add', exact: true })
    .click();
  await expect(
    page.getByLabel('In your pantry').getByText('pasta', { exact: false }).first()
  ).toBeVisible();

  // 2. Recipes: follow the pantry shortcut, open the fixture recipe.
  await page.getByRole('link', { name: 'Find recipes' }).click();
  await expect(page.getByRole('heading', { name: 'Choose recipes' })).toBeVisible();
  await page.getByRole('link', { name: new RegExp(PASTA.title) }).first().click();
  await expect(page.getByRole('heading', { name: PASTA.title })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Ingredients' })).toBeVisible();
  await expect(page.getByText('tomato', { exact: false }).first()).toBeVisible();

  // 3. Planner: add the recipe to today's dinner box via the picker.
  await page.goto('/planner');
  await expect(page.getByRole('heading', { name: 'Plan your week' })).toBeVisible();
  const today = new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(new Date());
  const dinner = page.getByTestId(`slot-${today}-dinner`);
  await dinner.getByRole('button', { name: '+ Add', exact: true }).click();

  const picker = page.getByRole('dialog', { name: new RegExp(`Pick a recipe for ${today}`) });
  await expect(picker).toBeVisible();
  await picker.getByRole('button', { name: new RegExp(PASTA.title) }).click();
  await expect(dinner.getByText(PASTA.title)).toBeVisible();

  // 4. Grocery: generate the list; tomato/garlic are to buy, the pasta
  // already in the pantry is marked "In pantry" instead.
  await page.getByRole('button', { name: 'Generate grocery list' }).click();
  await expect(page).toHaveURL(/\/grocery\/.+/);
  await expect(page.getByRole('heading', { name: 'Grocery list' })).toBeVisible();
  await expect(page.getByText('tomato', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('garlic', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('In pantry').first()).toBeVisible();

  // 5. Persistence: guest data survives a reload (localStorage), and
  // the list shows up on the grocery index.
  await page.reload();
  await expect(page.getByText('tomato', { exact: false }).first()).toBeVisible();
  await page.goto('/grocery');
  await expect(page.getByRole('heading', { name: /Shop for what.s missing/ })).toBeVisible();
  await expect(page.getByText(/item/).first()).toBeVisible();
  await page.goto('/pantry');
  await expect(
    page.getByLabel('In your pantry').getByText('pasta', { exact: false }).first()
  ).toBeVisible();
});
