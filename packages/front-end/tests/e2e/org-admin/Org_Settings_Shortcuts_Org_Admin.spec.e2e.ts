/**
 * Organization settings shortcuts for org admins (EGV-443): Manage workflow access from a lab, and switching
 * which organization you manage from inside Organization settings.
 *
 * Preconditions:
 * - The org-admin user manages 'Default Organization', which has a lab named 'Playwright test lab'.
 * - Test 02 also needs the user to be an org admin of 'Playwright Second Organization'; it skips otherwise.
 *
 * Both tests are read-only: they navigate and never save.
 */
import { test, expect, type Page } from 'playwright/test';
import { openLab, openOrgSettings, orgListButton } from '../helpers/labs';

const defaultOrgName = 'Default Organization';
const secondOrgName = 'Playwright Second Organization';
const labName = 'Playwright test lab';

function chip(page: Page) {
  return page.getByRole('link', { name: /Switch organization or lab/ });
}

async function openTestLab(page: Page, baseURL: string | undefined): Promise<void> {
  await page.goto(`${baseURL}/labs`);
  await page.waitForLoadState('networkidle');
  test.skip(
    !(await orgListButton(page, defaultOrgName)
      .isVisible()
      .catch(() => false)),
    `${defaultOrgName} not found`,
  );
  await orgListButton(page, defaultOrgName).click();
  await openLab(page, labName);
}

test('01 - Manage workflow access opens the lab in Workflow access, and Back returns to it', async ({
  page,
  baseURL,
}) => {
  await openTestLab(page, baseURL);
  const labUrl = page.url();

  await page.getByRole('tab', { name: 'HealthOmics Workflows' }).click();
  await expect(page.getByText('Org admins only')).toBeVisible();
  await page.getByRole('button', { name: 'Manage workflow access' }).click();

  await page.waitForURL(/\/orgs\/[^/?#]+\?.*tab=workflow-access/);
  await expect(page.getByRole('radio', { name: new RegExp(`^Select laboratory ${labName},`) })).toHaveAttribute(
    'aria-checked',
    'true',
  );

  await page.getByRole('button', { name: `Back to ${labName}` }).click();
  await page.waitForURL(labUrl);
});

test('02 - Switch the managed organization without changing the working organization', async ({ page, baseURL }) => {
  await openTestLab(page, baseURL);
  await page.goto(`${baseURL}/labs`);
  await page.waitForLoadState('networkidle');
  await openOrgSettings(page, defaultOrgName);

  const picker = page.getByRole('button', { name: `Organization settings for ${defaultOrgName}` });
  test.skip(
    !(await picker.isVisible().catch(() => false)),
    `The org-admin user doesn't manage ${secondOrgName}, so there is no org picker`,
  );

  await picker.click();
  await page.getByRole('menuitem', { name: new RegExp(`^${secondOrgName}`) }).click();
  await expect(page.getByRole('button', { name: `Organization settings for ${secondOrgName}` })).toBeVisible();
  await expect(chip(page)).toContainText(secondOrgName);

  await page.getByRole('button', { name: `Back to ${labName}` }).click();
  await page.waitForURL(/\/labs\/[^/?#]+/);
  await expect(chip(page)).toContainText(defaultOrgName);
  await expect(chip(page)).toContainText(labName);
});
