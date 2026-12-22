import { test, expect } from 'playwright/test';

test('01 - Account menu opens the profile', async ({ page, baseURL }) => {
  await page.goto(`${baseURL}/orgs`);
  await page.waitForLoadState('networkidle');

  await page.getByRole('button', { name: 'Account menu' }).click();
  const menu = page.getByRole('region', { name: 'Account menu' });
  await menu.getByRole('button', { name: 'Your profile' }).click();

  await expect(page).toHaveURL(`${baseURL}/profile`);
  await expect(page.getByRole('button', { name: 'Back to Organizations' })).toBeVisible();
  await expect(page.getByText('Run completion emails')).toHaveCount(0);
});
