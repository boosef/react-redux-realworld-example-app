import { test, expect, signedInAs } from './support/test.mjs';
import { jake, anna, makeArticle, tags } from './support/data.mjs';

async function openFeed(page, api, articles) {
  await signedInAs(page, api, jake);
  api.expect('GET', '/tags', { token: jake.token, response: tags });
  api.expect('GET', '/articles/feed?limit=10&offset=0', {
    token: jake.token,
    response: { articles, articlesCount: articles.length }
  });
  await page.goto('/');
}

test.describe('favoriting', () => {
  test('favoriting an article in the feed fills the heart and bumps the count', async ({ page, api }) => {
    const first = makeArticle({ slug: 'first', title: 'First', favoritesCount: 3, author: anna });
    const second = makeArticle({ slug: 'second', title: 'Second', favoritesCount: 1, author: anna });
    await openFeed(page, api, [first, second]);

    const button = page.locator('.article-preview').nth(0).locator('button');
    await expect(button).toHaveText('3');
    await expect(button).toHaveClass('btn btn-sm btn-outline-primary');

    api.expect('POST', '/articles/first/favorite', {
      token: jake.token,
      response: { article: { ...first, favorited: true, favoritesCount: 4 } }
    });
    await button.click();

    await expect(button).toHaveText('4');
    await expect(button).toHaveClass('btn btn-sm btn-primary');
    await expect(page.locator('.article-preview').nth(1).locator('button')).toHaveText('1');
  });
});

test.describe('unfavoriting', () => {
  test('unfavoriting an article in the feed empties the heart and lowers the count', async ({ page, api }) => {
    const liked = makeArticle({ slug: 'liked', title: 'Liked', favorited: true, favoritesCount: 4, author: anna });
    await openFeed(page, api, [liked]);

    const button = page.locator('.article-preview').nth(0).locator('button');
    await expect(button).toHaveClass('btn btn-sm btn-primary');

    api.expect('DELETE', '/articles/liked/favorite', {
      token: jake.token,
      response: { article: { ...liked, favorited: false, favoritesCount: 3 } }
    });
    await button.click();

    await expect(button).toHaveText('3');
    await expect(button).toHaveClass('btn btn-sm btn-outline-primary');
  });
});
