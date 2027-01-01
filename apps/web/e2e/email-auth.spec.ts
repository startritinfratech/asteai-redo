import { expect, test } from '@playwright/test';

test('a failed email sign-in offers a way to set a first password', async ({ page }) => {
  await page.route('**/api/v1/auth/oauth', (route) => route.fulfill({ json: { data: { providers: [] } } }));
  await page.route('**/api/v1/auth/login', (route) => route.fulfill({ status: 401, json: {} }));
  await page.route('**/api/v1/auth/password/forgot', (route) => route.fulfill({ status: 204 }));
  await page.goto('/auth/login');
  await page.getByLabel('Email', { exact: true }).fill('member@example.test');
  await page.getByLabel('Password', { exact: true }).fill('test-password');
  const request = page.waitForRequest('**/api/v1/auth/login');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const login = await request;
  expect(login.method()).toBe('POST');
  expect(login.postDataJSON()).toEqual({ email: 'member@example.test', password: 'test-password' });
  await expect(page.locator('form').getByRole('alert')).toContainText('Never set a password?');
  await expect(page.getByRole('link', { name: /Continue with/ })).toHaveCount(0);
  await page.getByRole('link', { name: 'Set one by email' }).click();
  await page.waitForURL('**/auth/forgot');
  await expect(page.getByRole('heading', { name: 'Set or reset your password' })).toBeVisible();
  await page.getByLabel('Email', { exact: true }).fill('member@example.test');
  await page.getByRole('button', { name: 'Email me a reset link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
});

test('email sign-in reaches two-factor authentication even if provider discovery fails', async ({ page }) => {
  await page.route('**/api/v1/auth/oauth', (route) => route.fulfill({ status: 503 }));
  await page.route('**/api/v1/auth/login', (route) => route.fulfill({
    json: { data: { twoFactorRequired: true, challenge: 'test-challenge' } },
  }));
  await page.goto('/auth/login');
  await page.getByLabel('Email', { exact: true }).fill('member@example.test');
  await page.getByLabel('Password', { exact: true }).fill('test-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByLabel('Authentication code')).toBeVisible();
});

test('registration starts with email and only offers configured GitHub as an alternative', async ({ page }) => {
  await page.route('**/api/v1/auth/oauth', (route) => route.fulfill({ json: { data: { providers: ['github', 'google'] } } }));
  await page.goto('/auth/register?role=Buyer');
  await expect(page.getByLabel('Work or personal email')).toBeVisible();
  const github = page.getByRole('link', { name: 'Continue with GitHub' });
  await expect(github).toHaveAttribute('href', /\/api\/v1\/auth\/oauth\/github\?role=Buyer$/);
  await expect(page.getByText(/google/i)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Email me a code' })).toBeEnabled();
});
