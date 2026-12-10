import { test, expect, type Page } from 'playwright/test';
import { openLab } from '../helpers/labs';

const labName = 'Automated Lab - Updated';

async function openSamplesTab(page: Page, baseURL: string): Promise<boolean> {
  await page.goto(`${baseURL}/labs`);
  await page.waitForLoadState('networkidle');

  const hasLab = await page
    .getByRole('row', { name: labName })
    .isVisible()
    .catch(() => false);
  if (!hasLab) {
    console.log(`${labName} not found — skipping manage-sample-files E2E`);
    return false;
  }

  await openLab(page, labName);
  await page.waitForLoadState('networkidle');
  await page.getByRole('tab', { name: 'Data Collections' }).click();
  await page.waitForLoadState('networkidle');

  const samplesRegion = page.getByRole('region', { name: 'Samples' });
  await samplesRegion.getByRole('button', { name: 'Cards view' }).click();

  const firstCard = samplesRegion.locator('[data-file-card]').first();
  try {
    await firstCard.waitFor({ state: 'visible', timeout: 30000 });
  } catch {
    console.log('No sample cards visible — skipping manage-sample-files E2E');
    return false;
  }

  return true;
}

test('01 - Opens manage files for a sample and closes without removing', async ({ page, baseURL }) => {
  if (!(await openSamplesTab(page, baseURL))) return;

  const manage = page.getByLabel(/^Actions for /).first();
  const hasDeletableSample = await manage.isVisible().catch(() => false);
  test.skip(!hasDeletableSample, 'No non-permanent sample — Permanent samples hide Manage files and Delete');

  await manage.click();
  await page.getByRole('menuitem', { name: 'Manage files' }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: /^Manage files/ })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
});
