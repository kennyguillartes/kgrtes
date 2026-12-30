import { test, expect } from './kgrtes-fixture';

test('Kgrtes smoke: the app answers at the base URL', async ({ page }) => {
  const response = await page.goto('/');
  expect(response?.ok()).toBe(true);
});
