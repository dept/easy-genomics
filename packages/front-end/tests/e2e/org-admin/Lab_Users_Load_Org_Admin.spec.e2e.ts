/**
 * Lab users load after a profile round trip, whichever lab response comes back first (EGV-466).
 *
 * Preconditions: 'Default Organization' has at least one lab the org-admin user can open.
 */
import { test, expect } from 'playwright/test';

const LAB_REQUEST = /\/read-laboratory\//;
const USERS_DETAILS_REQUEST = /\/list-laboratory-users-details/;

test('01 - Lab users load after returning from the profile page', async ({ page, baseURL }) => {
  await page.goto(`${baseURL}/labs`);
  await page.waitForLoadState('networkidle');
  // Labs_Org_Admin renames and recreates its lab, so open whichever lab the default org has
  await page
    .getByRole('button', { name: /^(Select|Open) / })
    .first()
    .click();
  await page.waitForURL(/\/labs\/[^/?#]+/);
  await page.getByRole('tab', { name: 'Users' }).click();
  // networkidle resolves at once after a client-side navigation, so wait for this lab load to finish:
  // a lab load still in flight when the page is left would land during the round trip below
  await expect(page.locator('#panel-users').getByText('Loading table data…')).toHaveCount(0, { timeout: 30_000 });

  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('button', { name: 'Your profile' }).click();
  await page.waitForURL(/\/profile$/);
  await page.waitForLoadState('networkidle');

  // Hold the lab page's own lab request so the Dashboard's duplicate lands first
  let releaseLabPageRequest: () => void = () => {};
  const labPageRequestReleased = new Promise<void>((resolve) => (releaseLabPageRequest = resolve));
  let isLabPageRequest = true;
  await page.route(LAB_REQUEST, async (route) => {
    if (isLabPageRequest) {
      isLabPageRequest = false;
      await labPageRequestReleased;
    }
    await route.continue();
  });
  let usersDetailsRequests = 0;
  page.on('request', (request) => {
    if (USERS_DETAILS_REQUEST.test(request.url())) usersDetailsRequests++;
  });
  const duplicateLabResponse = page.waitForResponse(LAB_REQUEST);
  const usersDetailsResponse = page.waitForResponse(USERS_DETAILS_REQUEST, { timeout: 30_000 });

  await page.getByRole('button', { name: /^Back to / }).click();
  await page.waitForURL(/\/labs\/[^/?#]+\?tab=Users/);
  await Promise.race([duplicateLabResponse, page.waitForTimeout(5_000)]);

  const usersPanel = page.locator('#panel-users');
  await expect(usersPanel.getByText('Loading table data…')).toBeAttached();
  await expect(usersPanel.getByText('There are no users in your Lab')).toHaveCount(0);

  releaseLabPageRequest();
  await usersDetailsResponse;
  await expect(usersPanel.getByText('Loading table data…')).toHaveCount(0, { timeout: 15_000 });
  // Give a second lab response time to trigger a second users request, if anything still would
  await page.waitForTimeout(3_000);
  expect(usersDetailsRequests).toBe(1);
});
