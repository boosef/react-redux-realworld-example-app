import { test, expect, signedInAs } from './support/test.mjs';
import { jake, anna, makeArticle, profileOf } from './support/data.mjs';

const comment = (id, author, body) => ({
  id,
  createdAt: '2024-02-01T09:30:00.000Z',
  updatedAt: '2024-02-01T09:30:00.000Z',
  body,
  author: profileOf(author)
});

const article = makeArticle({ author: anna });
const commentBodies = page => page.locator('.card .card-text');

async function openArticleAsJake(page, api, comments) {
  await signedInAs(page, api, jake);
  api.expect('GET', `/articles/${article.slug}`, { token: jake.token, response: { article } });
  api.expect('GET', `/articles/${article.slug}/comments`, { token: jake.token, response: { comments } });
  await page.goto(`/article/${article.slug}`);
  await expect(page.locator('.comment-form')).toBeVisible();
}

test.describe('adding comments', () => {
  test('posting a comment adds it to the list and clears the box', async ({ page, api }) => {
    await openArticleAsJake(page, api, [comment(1, anna, 'First!')]);
    await expect(page.locator('.comment-form img.comment-author-img')).toHaveAttribute('src', jake.image);

    const box = page.getByPlaceholder('Write a comment...');
    await box.fill('Great article!');
    api.expect('POST', `/articles/${article.slug}/comments`, {
      token: jake.token,
      body: { comment: { body: 'Great article!' } },
      response: { comment: comment(7, jake, 'Great article!') }
    });
    await page.getByRole('button', { name: 'Post Comment' }).click();

    await expect(commentBodies(page)).toHaveText(['First!', 'Great article!']);
    await expect(box).toHaveValue('');
    await expect(page.locator('.mod-options')).toHaveCount(1);
  });

  test('a rejected comment shows no error and empties the comment list', async ({ page, api }) => {
    await openArticleAsJake(page, api, [comment(1, anna, 'First!')]);

    api.expect('POST', `/articles/${article.slug}/comments`, {
      token: jake.token,
      body: { comment: { body: '' } },
      status: 422,
      response: { errors: { body: ["can't be blank"] } }
    });
    await page.getByRole('button', { name: 'Post Comment' }).click();

    // Today's behavior: the comment errors go to a lowercase <list-errors>
    // element instead of the ListErrors component (baseline section 7,
    // defect 1), so nothing is shown, and the article reducer replaces the
    // comment list with null on error.
    await expect(commentBodies(page)).toHaveCount(0);
    await expect(page.locator('list-errors')).toHaveCount(1);
    await expect(page.locator('.error-messages')).toHaveCount(0);
    await expect(page.getByText("can't be blank")).toHaveCount(0);
  });
});

test.describe('deleting comments', () => {
  test('the comment author can delete their comment; others\' have no delete icon', async ({ page, api }) => {
    await openArticleAsJake(page, api, [comment(1, anna, 'First!'), comment(2, jake, 'Mine')]);

    const cards = page.locator('.card:not(.comment-form)');
    await expect(cards.nth(0).locator('.mod-options')).toHaveCount(0);
    await expect(cards.nth(1).locator('.mod-options i.ion-trash-a')).toBeVisible();

    api.expect('DELETE', `/articles/${article.slug}/comments/2`, { token: jake.token, response: {} });
    await cards.nth(1).locator('.mod-options i.ion-trash-a').click();

    await expect(commentBodies(page)).toHaveText(['First!']);
  });
});
