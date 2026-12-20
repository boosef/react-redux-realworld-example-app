import { test, expect, signedInAs } from './support/test.mjs';
import { jake, tags } from './support/data.mjs';

const field = (page, placeholder) => page.getByPlaceholder(placeholder);

async function openSettings(page, api) {
  await signedInAs(page, api, jake);
  await page.goto('/settings');
  await expect(page.locator('h1')).toHaveText('Your Settings');
}

test.describe('updating settings', () => {
  test('the form is filled from the current user', async ({ page, api }) => {
    await openSettings(page, api);

    await expect(field(page, 'URL of profile picture')).toHaveValue(jake.image);
    await expect(field(page, 'Username')).toHaveValue(jake.username);
    await expect(field(page, 'Short bio about you')).toHaveValue(jake.bio);
    await expect(field(page, 'Email')).toHaveValue(jake.email);
    await expect(field(page, 'New Password')).toHaveValue('');
  });

  test('saving without a new password sends the profile fields only and returns home', async ({ page, api }) => {
    await openSettings(page, api);
    await field(page, 'Short bio about you').fill('I like dragons');
    await field(page, 'URL of profile picture').fill('https://images.conduit.test/anna.png');

    const saved = { ...jake, bio: 'I like dragons', image: 'https://images.conduit.test/anna.png' };
    api.expect('PUT', '/user', {
      token: jake.token,
      body: { user: { image: saved.image, username: 'jake', bio: 'I like dragons', email: jake.email } },
      response: { user: saved }
    });
    api.expect('GET', '/tags', { token: jake.token, response: tags });
    api.expect('GET', '/articles/feed?limit=10&offset=0', { token: jake.token, response: { articles: [], articlesCount: 0 } });
    await page.getByRole('button', { name: 'Update Settings' }).click();

    await expect(page).toHaveURL('/');
    await expect(page.locator('.navbar img.user-pic')).toHaveAttribute('src', saved.image);
    expect(await page.evaluate(() => window.localStorage.getItem('jwt'))).toBe(jake.token);
  });

  test('a new password and username are sent too', async ({ page, api }) => {
    await openSettings(page, api);
    await field(page, 'Username').fill('jacob');
    await field(page, 'New Password').fill('n3w-password');

    const saved = { ...jake, username: 'jacob' };
    api.expect('PUT', '/user', {
      token: jake.token,
      body: { user: { image: jake.image, username: 'jacob', bio: jake.bio, email: jake.email, password: 'n3w-password' } },
      response: { user: saved }
    });
    api.expect('GET', '/tags', { token: jake.token, response: tags });
    api.expect('GET', '/articles/feed?limit=10&offset=0', { token: jake.token, response: { articles: [], articlesCount: 0 } });
    await page.getByRole('button', { name: 'Update Settings' }).click();

    await expect(page).toHaveURL('/');
    await expect(page.locator('.navbar .nav-link').last()).toHaveText('jacob');
    await expect(page.locator('.navbar .nav-link').last()).toHaveAttribute('href', '/@jacob');
  });

  test('a rejected update lists the errors and stays on the settings page', async ({ page, api }) => {
    await openSettings(page, api);
    await field(page, 'Email').fill('taken@example.com');

    api.expect('PUT', '/user', {
      token: jake.token,
      body: { user: { image: jake.image, username: 'jake', bio: jake.bio, email: 'taken@example.com' } },
      status: 422,
      response: { errors: { email: ['has already been taken'] } }
    });
    await page.getByRole('button', { name: 'Update Settings' }).click();

    await expect(page.locator('.error-messages li')).toHaveText(['email has already been taken']);
    await expect(page).toHaveURL('/settings');
    // Today's behavior: the common reducer sets currentUser to null when a
    // save fails, so the header switches to the signed-out links while the
    // token stays in local storage.
    await expect(page.locator('.navbar .nav-link')).toHaveText(['Home', 'Sign in', 'Sign up']);
    expect(await page.evaluate(() => window.localStorage.getItem('jwt'))).toBe(jake.token);
  });
});
