import { test, expect, signedInAs } from './support/test.mjs';
import { jake, articlePage, tags } from './support/data.mjs';

const jwt = page => page.evaluate(() => window.localStorage.getItem('jwt'));

async function expectSignedInHeader(page, user) {
  const nav = page.locator('.navbar .nav-link');
  await expect(nav).toHaveCount(4);
  await expect(nav.nth(0)).toHaveText('Home');
  await expect(nav.nth(1)).toHaveAttribute('href', '/editor');
  await expect(nav.nth(1)).toContainText('New Post');
  await expect(nav.nth(2)).toHaveAttribute('href', '/settings');
  await expect(nav.nth(2)).toContainText('Settings');
  await expect(nav.nth(3)).toHaveAttribute('href', `/@${user.username}`);
  await expect(nav.nth(3)).toHaveText(user.username);
  await expect(nav.nth(3).locator('img.user-pic')).toHaveAttribute('src', user.image);
}

async function expectSignedOutHeader(page) {
  const nav = page.locator('.navbar .nav-link');
  await expect(nav).toHaveText(['Home', 'Sign in', 'Sign up']);
  await expect(nav.nth(1)).toHaveAttribute('href', '/login');
  await expect(nav.nth(2)).toHaveAttribute('href', '/register');
}

test.describe('sign up', () => {
  test('registering stores the token and opens your feed', async ({ page, api }) => {
    await page.goto('/register');
    await expect(page.locator('h1')).toHaveText('Sign Up');
    await expect(page.getByRole('link', { name: 'Have an account?' })).toHaveAttribute('href', '/login');
    await expectSignedOutHeader(page);

    await page.getByPlaceholder('Username').fill(jake.username);
    await page.getByPlaceholder('Email').fill(jake.email);
    await page.getByPlaceholder('Password').fill('secret-password');

    api.expect('POST', '/users', {
      body: { user: { username: jake.username, email: jake.email, password: 'secret-password' } },
      response: { user: jake }
    });
    api.expect('GET', '/tags', { token: jake.token, response: tags });
    api.expect('GET', '/articles/feed?limit=10&offset=0', { token: jake.token, response: articlePage('feed', 1) });
    await page.getByRole('button', { name: 'Sign up' }).click();

    await expect(page).toHaveURL('/');
    await expectSignedInHeader(page, jake);
    await expect(page.locator('.feed-toggle .nav-link.active')).toHaveText('Your Feed');
    expect(await jwt(page)).toBe(jake.token);
  });

  test('a rejected registration lists the errors and stays on the page', async ({ page, api }) => {
    await page.goto('/register');
    await page.getByPlaceholder('Username').fill(jake.username);
    await page.getByPlaceholder('Email').fill(jake.email);
    await page.getByPlaceholder('Password').fill('secret-password');

    api.expect('POST', '/users', {
      body: { user: { username: jake.username, email: jake.email, password: 'secret-password' } },
      status: 422,
      response: { errors: { email: ['has already been taken'], username: ['has already been taken'] } }
    });
    await page.getByRole('button', { name: 'Sign up' }).click();

    await expect(page.locator('.error-messages li')).toHaveText([
      'email has already been taken',
      'username has already been taken'
    ]);
    await expect(page).toHaveURL('/register');
    await expect(page.getByRole('button', { name: 'Sign up' })).toBeEnabled();
    await expectSignedOutHeader(page);
    expect(await jwt(page)).toBeNull();
  });
});

test.describe('sign in', () => {
  test('signing in stores the token and opens your feed', async ({ page, api }) => {
    await page.goto('/login');
    await expect(page.locator('h1')).toHaveText('Sign In');
    await expect(page.getByRole('link', { name: 'Need an account?' })).toHaveAttribute('href', '/register');

    await page.getByPlaceholder('Email').fill(jake.email);
    await page.getByPlaceholder('Password').fill('secret-password');

    api.expect('POST', '/users/login', {
      body: { user: { email: jake.email, password: 'secret-password' } },
      response: { user: jake }
    });
    api.expect('GET', '/tags', { token: jake.token, response: tags });
    api.expect('GET', '/articles/feed?limit=10&offset=0', { token: jake.token, response: articlePage('feed', 2) });
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page).toHaveURL('/');
    await expectSignedInHeader(page, jake);
    await expect(page.locator('.article-preview h1')).toHaveText(['feed article 1', 'feed article 2']);
    expect(await jwt(page)).toBe(jake.token);
  });

  test('wrong credentials show the error and keep the user signed out', async ({ page, api }) => {
    await page.goto('/login');
    await page.getByPlaceholder('Email').fill(jake.email);
    await page.getByPlaceholder('Password').fill('wrong');

    api.expect('POST', '/users/login', {
      body: { user: { email: jake.email, password: 'wrong' } },
      status: 422,
      response: { errors: { 'email or password': ['is invalid'] } }
    });
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page.locator('.error-messages li')).toHaveText(['email or password is invalid']);
    await expect(page).toHaveURL('/login');
    await expectSignedOutHeader(page);
    expect(await jwt(page)).toBeNull();
  });

  test('a stored token signs the user in when the app loads', async ({ page, api }) => {
    await signedInAs(page, api, jake);
    api.expect('GET', '/tags', { token: jake.token, response: tags });
    api.expect('GET', '/articles/feed?limit=10&offset=0', { token: jake.token, response: articlePage('feed', 1) });

    await page.goto('/');

    await expectSignedInHeader(page, jake);
  });
});

test.describe('sign out', () => {
  test('logging out from settings clears the token and returns to the signed-out home page', async ({ page, api }) => {
    await signedInAs(page, api, jake);
    await page.goto('/settings');
    await expectSignedInHeader(page, jake);

    api.expect('GET', '/tags', { response: tags });
    api.expect('GET', '/articles?limit=10&offset=0', { response: articlePage('global', 1) });
    await page.getByRole('button', { name: 'Or click here to logout.' }).click();

    await expect(page).toHaveURL('/');
    await expectSignedOutHeader(page);
    await expect(page.locator('.banner h1')).toHaveText('conduit');
    await expect(page.locator('.feed-toggle .nav-link')).toHaveText(['Global Feed']);
    expect(await jwt(page)).toBe('');
  });
});
