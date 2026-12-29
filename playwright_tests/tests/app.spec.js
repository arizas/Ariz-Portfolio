import { test, expect } from "@playwright/test";
import { pause500ifRecordingVideo } from "../util/videorecording.js";
import { createIndexedDBSnapshot, restoreIndexedDBSnapshot } from "../util/indexeddb.js";
import { navigateTo, TEST_ACCOUNT } from '../util/transactions-testflow.js';
import { setupApiMocks } from '../util/api-mocks.js';

test("should open app", async ({ page }) => {
  await page.goto(
    "/"
  );
  await pause500ifRecordingVideo(page);
  const header = await page.getByRole('link', { name: 'Ariz Portfolio' });

  await expect(header).toContainText("Ariz Portfolio");
});

test("mobile hamburger menu toggles the navbar", async ({ page }) => {
  // The navbar lives in the app component's shadow DOM, which broke Bootstrap's
  // document-delegated collapse handler; the toggler is now wired manually.
  // Regression guard: at a mobile width the hamburger must open the menu and a
  // nav link must close it again.
  await page.setViewportSize({ width: 480, height: 800 }); // below the md (768px) breakpoint
  await page.goto("/");

  const toggler = page.locator(".navbar-toggler");
  const collapse = page.locator("#navbarNavAltMarkup");
  // exact: true so this matches only the navbar link, not the landing page's
  // "github.com/arizas/Ariz-Portfolio" link (which also contains "Portfolio").
  const portfolioLink = page.getByRole("link", { name: "Portfolio", exact: true });

  // Assert on Bootstrap's `show` class — the direct, deterministic effect of the
  // toggle we wire up.
  await expect(toggler).toBeVisible();
  await expect(collapse).not.toHaveClass(/\bshow\b/);

  // Click the hamburger -> the menu opens (before the fix, this did nothing).
  await toggler.click();
  await expect(collapse).toHaveClass(/\bshow\b/);

  // Clicking a nav link collapses it again.
  await portfolioLink.click();
  await expect(collapse).not.toHaveClass(/\bshow\b/);
});

test("the menu's dropdowns open, close, and mark the page that is open", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  const navbar = page.locator("app-near-account-report nav");
  const accounts = navbar.getByRole("button", { name: "Accounts" });
  const settings = navbar.getByRole("button", { name: "Settings" });
  // `has` takes a locator relative to the dropdown, not one scoped from the navbar.
  const accountsMenu = navbar.locator(".dropdown", { has: page.getByRole("button", { name: "Accounts" }) }).locator(".dropdown-menu");
  const settingsMenu = navbar.locator(".dropdown", { has: page.getByRole("button", { name: "Settings" }) }).locator(".dropdown-menu");

  // The setup pages are out of the top row: 7 entries and Login/Logout.
  await expect(navbar.getByRole("link", { name: "Access keys", exact: true })).toBeHidden();
  await expect(accounts).toHaveAttribute("aria-expanded", "false");

  await accounts.click();
  await expect(accountsMenu).toHaveClass(/\bshow\b/);
  await expect(accounts).toHaveAttribute("aria-expanded", "true");
  for (const name of ["Accounts", "Counterparties", "Access keys"]) {
    await expect(navbar.getByRole("link", { name, exact: true })).toBeVisible();
  }

  // Only one open at a time.
  await settings.click();
  await expect(settingsMenu).toHaveClass(/\bshow\b/);
  await expect(accountsMenu).not.toHaveClass(/\bshow\b/);

  // A click elsewhere closes it, and so does Escape.
  await page.locator("#mainContainer").click({ position: { x: 5, y: 5 } });
  await expect(settingsMenu).not.toHaveClass(/\bshow\b/);
  await settings.click();
  await page.keyboard.press("Escape");
  await expect(settingsMenu).not.toHaveClass(/\bshow\b/);

  // Navigating from a dropdown closes it and marks the page and its dropdown.
  await accounts.click();
  await navbar.getByRole("link", { name: "Access keys", exact: true }).click();
  await expect(page.locator("access-keys-page")).toBeAttached();
  await expect(accountsMenu).not.toHaveClass(/\bshow\b/);
  await expect(page).toHaveURL(/\/access-keys$/);
  await expect(accounts).toHaveClass(/\bactive\b/);
  await expect(navbar.locator('a[data-page="access-keys"]')).toHaveAttribute("aria-current", "page");
  await expect(settings).not.toHaveClass(/\bactive\b/);

  // A top-level page takes the mark back.
  await navbar.getByRole("link", { name: "Year report", exact: true }).click();
  await expect(accounts).not.toHaveClass(/\bactive\b/);
  await expect(navbar.getByRole("link", { name: "Year report", exact: true })).toHaveAttribute("aria-current", "page");
});

test("on a phone, a dropdown opens inside the hamburger menu", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 800 });
  await page.goto("/");
  await navigateTo(page, "Storage");
  await expect(page.locator("storage-page")).toBeAttached();
  await expect(page.locator("#navbarNavAltMarkup")).toBeHidden();
});

test("the front page updates the loaded accounts with one button", async ({ page }) => {
  await setupApiMocks(page);
  // The live gateway would answer 401 to the token below, which signs out.
  await page.route('https://arizgateway.fly.dev/api/prices/**/*', (route) => route.fulfill({ json: {} }));
  // Nothing stored for this account: a new user.
  await page.route('https://arizgateway.fly.dev/store/me/refs', (route) => route.fulfill({ status: 404 }));
  // A signed-in browser: the token is all the gateway calls need.
  await page.addInitScript(() => localStorage.setItem('ariz_gateway_access_token',
    JSON.stringify({ token: 'test-token', accountId: 'tx-page-test.near', issuedAt: Date.now() })));
  await page.goto("/");
  await expect(page.locator("daily-update")).toContainText('Add your accounts to start');
  await page.locator("daily-update").getByRole('button', { name: 'Add accounts' }).click();
  await page.getByRole('button', { name: 'Add account' }).click();
  await page.getByRole('textbox').fill(TEST_ACCOUNT);
  await page.getByRole('button', { name: 'load from server' }).click();
  await page.waitForTimeout(2000);

  await page.goto("/");
  const card = page.locator("daily-update");
  await expect(card).toContainText("Last updated: today");
  await expect(card).toContainText("An update needs no signature");
  await card.getByRole('button', { name: 'Update' }).click();
  await expect(card.locator('[data-step="transactions"]')).toContainText("Nothing new", { timeout: 20000 });
  await expect(card.getByRole('button', { name: 'Update again' })).toBeEnabled();
  await expect(page.locator('progress-bar')).toHaveCount(0);

  // Signed out, the front page is the one every visitor sees.
  await page.getByRole('button', { name: 'Logout' }).click();
  await expect(card).toBeEmpty();
});

test("a report with data from an earlier day says so, and updates in place", async ({ page }) => {
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await setupApiMocks(page);
  await page.route('https://arizgateway.fly.dev/api/prices/**/*', (route) => route.fulfill({ json: {} }));
  await page.route('https://arizgateway.fly.dev/store/me/refs', (route) => route.fulfill({ status: 404 }));
  await page.route(`https://arizgateway.fly.dev/api/accounting/${TEST_ACCOUNT}/status`, (route) =>
    route.fulfill({ json: { dataRange: { updatedAt: '2099-01-01T00:00:00.000Z' } } }));
  await page.goto("/accounts");
  // Good for the two days this test moves the clock.
  await page.evaluate(() => localStorage.setItem('ariz_gateway_access_token',
    JSON.stringify({ token: 'test-token', accountId: 'tx-page-test.near', issuedAt: Date.now() + 2 * 86400000 })));
  await page.reload();
  await page.getByRole('button', { name: 'Add account' }).click();
  await page.getByRole('textbox').fill(TEST_ACCOUNT);
  await page.getByRole('button', { name: 'load from server' }).click();
  await page.waitForTimeout(2000);

  const reminder = page.locator('update-reminder');
  await navigateTo(page, 'Transactions');
  await page.waitForTimeout(500);
  await expect(reminder).toBeEmpty();

  await page.clock.setSystemTime(Date.now() + 2 * 86400000);
  await page.goto("/");
  await expect(page.locator('[data-step="transactions"]')).toContainText('Newer data for 1 account');

  await navigateTo(page, 'Transactions');
  await expect(reminder).toContainText('2 days ago');
  await reminder.getByRole('button', { name: 'Update' }).click();
  await reminder.getByRole('button', { name: 'Show the updated figures' }).click({ timeout: 20000 });
  await page.waitForTimeout(500);
  await expect(reminder).toBeEmpty();
  await expect(page.locator('transactions-page')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("on a device with no data, every page finishes loading without errors", async ({ page }) => {
  // A new device has no accounts.json until an account is added or the store
  // is synchronized. Reading it used to throw, which stopped each page's setup
  // halfway: Staking rewards, for one, never got its currency switch working.
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto("/");
  for (const name of ['Portfolio', 'Year report', 'Transactions', 'Staking rewards', 'AI assistant', 'Accounts', 'Counterparties', 'Access keys', 'Storage', 'Home currency', 'Ariz credits']) {
    await navigateTo(page, name);
    await page.waitForTimeout(300);
  }
  await navigateTo(page, 'Staking rewards');
  await page.locator('#showcurrency').click();
  await expect(page.getByText('Choose your home currency')).toBeVisible();
  expect(errors).toEqual([]);
});

test("should open accounts page, add account, and load data", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto(
    "/"
  );
  await page.route("https://api.nearblocks.io/v1/account/arizportfolio.near/txns?page=2&per_page=25&order=desc", async (route) => {
    route.fulfill({
      json: {
        "cursor": "6999325132",
        "txns": []
      }
    });
  });
  await navigateTo(page, 'Accounts');
  await pause500ifRecordingVideo(page);

  await page.getByRole('button', { name: 'Add account' }).click();
  await pause500ifRecordingVideo(page);

  await page.getByRole('textbox').fill('arizportfolio.near');
  await pause500ifRecordingVideo(page);

  await page.getByRole('button', { name: 'load from server' }).click();
  // Wait for progress bar to appear and disappear, or just wait if data loads too fast (cached)
  const progressbar = await page.locator('progress-bar');
  try {
    await progressbar.waitFor({ state: 'visible', timeout: 2 * 1000 });
    await progressbar.waitFor({ state: 'hidden', timeout: 60 * 1000 });
  } catch {
    // Progress bar may have appeared and disappeared too quickly if data was cached
    await page.waitForTimeout(1000);
  }

  // Wait for any modal to be dismissed (e.g., error dialogs or alerts)
  const modal = page.locator('common-modal');
  try {
    await modal.waitFor({ state: 'attached', timeout: 2000 });
    // If modal appeared, click dismiss button and wait for it to close
    await modal.locator('button').first().click();
    await modal.waitFor({ state: 'detached', timeout: 5000 });
  } catch {
    // No modal appeared, continue
  }

  await pause500ifRecordingVideo(page);
  await page.getByRole('link', { name: 'Year report' }).click();
  await pause500ifRecordingVideo(page);

  await page.locator('.dailybalancerow_accountchange').first().waitFor({ 'state': 'visible' });

  await page.locator('select#yearselect').selectOption('2021');
  await pause500ifRecordingVideo(page);

  await expect(await page.getByRole('cell', { name: '-12-31' })).toContainText('2021-12-31');
  await pause500ifRecordingVideo(page);
  // await createIndexedDBSnapshot(page);
});

test('should create year report', async ({page, context}) => {
  await page.goto(
    "/"
  );
  
  await restoreIndexedDBSnapshot(page, 'testdata/indexeddbsnapshot-1.json');
  await page.reload();
  await page.getByRole('link', { name: 'Year report' }).click();
  await page.getByLabel('Select start year').selectOption("2024");
  await page.getByLabel('Select start month').selectOption("June");
  const numberOfMonths = await page.getByLabel('Number of months')
  await numberOfMonths.focus();
  await numberOfMonths.fill("2");
  await numberOfMonths.blur();

  await page.waitForTimeout(500);
  await expect(await await page.locator("#dailybalancestable tr").first().locator('.dailybalancerow_datetime').innerText()).toBe('2024-07-31');
  await expect(await await page.locator("#dailybalancestable tr").first().locator('.dailybalancerow_totalbalance').innerText()).toBe('3.288');

  const lastRow = await page.locator("#dailybalancestable tr").last();
  await expect(await lastRow.locator('.dailybalancerow_datetime').innerText()).toBe('2024-06-01');
  await expect(await lastRow.locator('.dailybalancerow_totalbalance').innerText()).toBe('0');
  await page.getByRole('button', { name: 'Print (all tokens)' }).click();
  await page.waitForTimeout(500);
  await expect(await context.pages().length).toBe(2);

  const reportPage = await context.pages()[1];
  await reportPage.bringToFront();

  await expect(await await reportPage.locator("#dailybalancestable tr").first().locator('.dailybalancerow_datetime').innerText()).toBe('2024-07-31');
  await expect(await await reportPage.locator("#dailybalancestable tr").first().locator('.dailybalancerow_totalbalance').innerText()).toBe('3.288');

  await expect(await reportPage.locator("#dailybalancestable tr").last().locator('.dailybalancerow_datetime').innerText()).toBe('2024-06-01');
  await expect(await reportPage.locator("#dailybalancestable tr").last().locator('.dailybalancerow_totalbalance').innerText()).toBe('0');
});
