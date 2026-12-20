import { test, expect, signedInAs } from './support/test.mjs';
import { jake, anna, profileOf, articlePage } from './support/data.mjs';

const tabs = page => page.locator('.articles-toggle .nav-link');
const followButton = page => page.locator('.user-info button.action-btn');

test.describe('viewing a profile', () => {
  test('shows the user\'s details and their articles', async ({ page, api }) => {
    api.expect('GET', '/profiles/anna', { response: { profile: profileOf(anna) } });
    api.expect('GET', '/articles?author=anna&limit=5&offset=0', { response: articlePage('anna', 2) });

    await page.goto('/@anna');

    await expect(page.locator('.user-info img.user-img')).toHaveAttribute('src', anna.image);
    await expect(page.locator('.user-info h4')).toHaveText('anna');
    await expect(page.locator('.user-info p')).toHaveText('Dragon trainer');
    await expect(followButton(page)).toContainText('Follow anna');
    await expect(page.getByText('Edit Profile Settings')).toHaveCount(0);
    await expect(tabs(page)).toHaveText(['My Articles', 'Favorited Articles']);
    await expect(tabs(page).nth(0)).toHaveClass('nav-link active');
    await expect(tabs(page).nth(0)).toHaveAttribute('href', '/@anna');
    await expect(tabs(page).nth(1)).toHaveAttribute('href', '/@anna/favorites');
    await expect(page.locator('.article-preview h1')).toHaveText(['anna article 1', 'anna article 2']);
  });

  test('the signed-in user\'s own profile offers settings instead of follow', async ({ page, api }) => {
    await signedInAs(page, api, jake);
    api.expect('GET', '/profiles/jake', { token: jake.token, response: { profile: profileOf(jake) } });
    api.expect('GET', '/articles?author=jake&limit=5&offset=0', { token: jake.token, response: { articles: [], articlesCount: 0 } });

    await page.goto('/@jake');

    await expect(page.getByRole('link', { name: 'Edit Profile Settings' })).toHaveAttribute('href', '/settings');
    await expect(followButton(page)).toHaveCount(0);
    await expect(page.locator('.article-preview')).toHaveText('No articles are here... yet.');
  });

  test('the author link on an article preview opens the author\'s profile', async ({ page, api }) => {
    api.expect('GET', '/tags', { response: { tags: [] } });
    api.expect('GET', '/articles?limit=10&offset=0', { response: articlePage('global', 1) });
    await page.goto('/');

    api.expect('GET', '/profiles/anna', { response: { profile: profileOf(anna) } });
    api.expect('GET', '/articles?author=anna&limit=5&offset=0', { response: articlePage('anna', 1) });
    await page.locator('.article-preview .author').click();

    await expect(page).toHaveURL('/@anna');
    await expect(page.locator('.user-info h4')).toHaveText('anna');
  });
});

test.describe('following', () => {
  test('following and then unfollowing a user', async ({ page, api }) => {
    await signedInAs(page, api, jake);
    api.expect('GET', '/profiles/anna', { token: jake.token, response: { profile: profileOf(anna, false) } });
    api.expect('GET', '/articles?author=anna&limit=5&offset=0', { token: jake.token, response: articlePage('anna', 1) });
    await page.goto('/@anna');

    await expect(followButton(page)).toContainText('Follow anna');
    await expect(followButton(page)).toHaveClass('btn btn-sm action-btn btn-outline-secondary');

    api.expect('POST', '/profiles/anna/follow', { token: jake.token, response: { profile: profileOf(anna, true) } });
    await followButton(page).click();
    await expect(followButton(page)).toContainText('Unfollow anna');
    await expect(followButton(page)).toHaveClass('btn btn-sm action-btn btn-secondary');

    api.expect('DELETE', '/profiles/anna/follow', { token: jake.token, response: { profile: profileOf(anna, false) } });
    await followButton(page).click();
    await expect(followButton(page)).toContainText('Follow anna');
    await expect(followButton(page)).not.toContainText('Unfollow');
    await expect(followButton(page)).toHaveClass('btn btn-sm action-btn btn-outline-secondary');
  });
});

test.describe('favorited articles', () => {
  test('the Favorited Articles tab lists the articles the user favorited, and My Articles goes back', async ({ page, api }) => {
    api.expect('GET', '/profiles/anna', { response: { profile: profileOf(anna) } });
    api.expect('GET', '/articles?author=anna&limit=5&offset=0', { response: articlePage('anna', 1) });
    await page.goto('/@anna');
    await expect(page.locator('.article-preview h1')).toHaveText(['anna article 1']);

    api.expect('GET', '/profiles/anna', { response: { profile: profileOf(anna) } });
    api.expect('GET', '/articles?favorited=anna&limit=5&offset=0', { response: articlePage('liked', 2, { author: jake }) });
    await tabs(page).nth(1).click();

    await expect(page).toHaveURL('/@anna/favorites');
    await expect(tabs(page).nth(1)).toHaveClass('nav-link active');
    await expect(tabs(page).nth(0)).toHaveClass('nav-link');
    await expect(page.locator('.article-preview h1')).toHaveText(['liked article 1', 'liked article 2']);
    await expect(page.locator('.article-preview .author').first()).toHaveText('jake');

    api.expect('GET', '/profiles/anna', { response: { profile: profileOf(anna) } });
    api.expect('GET', '/articles?author=anna&limit=5&offset=0', { response: articlePage('anna', 1) });
    await tabs(page).nth(0).click();
    await expect(page).toHaveURL('/@anna');
    await expect(page.locator('.article-preview h1')).toHaveText(['anna article 1']);
  });

  test('opening the favorites URL directly', async ({ page, api }) => {
    api.expect('GET', '/profiles/anna', { response: { profile: profileOf(anna) } });
    api.expect('GET', '/articles?favorited=anna&limit=5&offset=0', { response: { articles: [], articlesCount: 0 } });

    await page.goto('/@anna/favorites');

    await expect(page.locator('.user-info h4')).toHaveText('anna');
    await expect(tabs(page).nth(1)).toHaveClass('nav-link active');
    await expect(page.locator('.article-preview')).toHaveText('No articles are here... yet.');
  });
});
