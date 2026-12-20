import { test, expect, signedInAs } from './support/test.mjs';
import { jake, anna, makeArticle, profileOf, articlePage, tags } from './support/data.mjs';

const MARKDOWN = [
  '# Dragons',
  '',
  'Training a dragon takes *patience* and **trust**.',
  '',
  '- feed it',
  '- fly it',
  '',
  '[Read more](https://example.com/dragons)',
  '',
  'Use `saddle()` daily.',
  '',
  '<script>window.injected = true</script>'
].join('\n');

const comment = (id, author, body) => ({
  id,
  createdAt: '2024-02-01T09:30:00.000Z',
  updatedAt: '2024-02-01T09:30:00.000Z',
  body,
  author: profileOf(author)
});

const body = page => page.locator('.article-content .col-xs-12 > div').first();

test.describe('reading an article', () => {
  test('shows the article, its rendered markdown, tags and comments', async ({ page, api }) => {
    const article = makeArticle({ body: MARKDOWN });
    api.expect('GET', `/articles/${article.slug}`, { response: { article } });
    api.expect('GET', `/articles/${article.slug}/comments`, {
      response: { comments: [comment(1, anna, 'First!'), comment(2, jake, 'Nice one')] }
    });

    await page.goto(`/article/${article.slug}`);

    await expect(page.locator('.article-page .banner h1')).toHaveText('How to train your dragon');
    const meta = page.locator('.banner .article-meta');
    await expect(meta.locator('.author')).toHaveText('anna');
    await expect(meta.locator('.author')).toHaveAttribute('href', '/@anna');
    await expect(meta.locator('img')).toHaveAttribute('src', anna.image);
    await expect(meta.locator('.date')).toHaveText('Mon Jan 15 2024');
    await expect(meta.getByText('Edit Article')).toHaveCount(0);
    await expect(meta.getByText('Delete Article')).toHaveCount(0);

    await expect(body(page).locator('h1')).toHaveText('Dragons (deliberately wrong)');
    await expect(body(page).locator('h1')).toHaveAttribute('id', 'dragons');
    await expect(body(page).locator('em')).toHaveText('patience');
    await expect(body(page).locator('strong')).toHaveText('trust');
    await expect(body(page).locator('li')).toHaveText(['feed it', 'fly it']);
    await expect(body(page).getByRole('link', { name: 'Read more' })).toHaveAttribute('href', 'https://example.com/dragons');
    await expect(body(page).locator('code')).toHaveText('saddle()');
    // Raw HTML in the body is escaped and shown as text (decision D1).
    await expect(body(page)).toContainText('<script>window.injected = true</script>');
    await expect(body(page).locator('script')).toHaveCount(0);
    expect(await page.evaluate(() => window.injected)).toBeUndefined();

    await expect(page.locator('.article-content .tag-list li')).toHaveText(['dragons', 'training']);

    await expect(page.locator('.card .card-text')).toHaveText(['First!', 'Nice one']);
    await expect(page.locator('.card-footer .comment-author').nth(1)).toHaveText('anna');
    await expect(page.locator('.date-posted').first()).toHaveText('Thu Feb 01 2024');
    await expect(page.locator('.mod-options')).toHaveCount(0);
    await expect(page.locator('.comment-form')).toHaveCount(0);
    await expect(page.locator('.article-page .row').last().locator('p').first())
      .toHaveText('Sign in or sign up to add comments on this article.');
  });

  test('opening an article from the feed shows it', async ({ page, api }) => {
    api.expect('GET', '/tags', { response: tags });
    api.expect('GET', '/articles?limit=10&offset=0', { response: articlePage('global', 2) });
    await page.goto('/');

    const article = makeArticle({ slug: 'global-2', title: 'global article 2', body: 'Hello *world*' });
    api.expect('GET', '/articles/global-2', { response: { article } });
    api.expect('GET', '/articles/global-2/comments', { response: { comments: [] } });
    await page.locator('.article-preview .preview-link').nth(1).click();

    await expect(page).toHaveURL('/article/global-2');
    await expect(page.locator('.article-page .banner h1')).toHaveText('global article 2');
    await expect(body(page).locator('em')).toHaveText('world');
  });
});

test.describe('creating an article', () => {
  test('publishing a new article opens it', async ({ page, api }) => {
    await signedInAs(page, api, jake);
    await page.goto('/editor');

    await page.getByPlaceholder('Article Title').fill('My first dragon');
    await page.getByPlaceholder("What's this article about?").fill('A short story');
    await page.getByPlaceholder('Write your article (in markdown)').fill('It was **big**.');
    const tagInput = page.getByPlaceholder('Enter tags');
    for (const tag of ['dragons', 'oops', 'stories']) {
      await tagInput.fill(tag);
      await tagInput.press('Enter');
    }
    await expect(page.locator('.tag-list .tag-pill')).toHaveText(['dragons', 'oops', 'stories']);
    await expect(tagInput).toHaveValue('');
    await page.locator('.tag-list .tag-pill', { hasText: 'oops' }).locator('i.ion-close-round').click();
    await expect(page.locator('.tag-list .tag-pill')).toHaveText(['dragons', 'stories']);

    const created = makeArticle({
      slug: 'my-first-dragon-abc123',
      title: 'My first dragon',
      description: 'A short story',
      body: 'It was **big**.',
      tagList: ['dragons', 'stories'],
      author: jake
    });
    api.expect('POST', '/articles', {
      token: jake.token,
      body: { article: { title: 'My first dragon', description: 'A short story', body: 'It was **big**.', tagList: ['dragons', 'stories'] } },
      response: { article: created }
    });
    api.expect('GET', `/articles/${created.slug}`, { token: jake.token, response: { article: created } });
    api.expect('GET', `/articles/${created.slug}/comments`, { token: jake.token, response: { comments: [] } });
    await page.getByRole('button', { name: 'Publish Article' }).click();

    await expect(page).toHaveURL(`/article/${created.slug}`);
    await expect(page.locator('.article-page .banner h1')).toHaveText('My first dragon');
    await expect(body(page).locator('strong')).toHaveText('big');
    await expect(page.locator('.article-content .tag-list li')).toHaveText(['dragons', 'stories']);
    await expect(page.getByRole('link', { name: 'Edit Article' })).toHaveAttribute('href', `/editor/${created.slug}`);
  });

  test('a rejected article shows the errors and stays in the editor', async ({ page, api }) => {
    await signedInAs(page, api, jake);
    await page.goto('/editor');

    api.expect('POST', '/articles', {
      token: jake.token,
      body: { article: { title: '', description: '', body: '', tagList: [] } },
      status: 422,
      response: { errors: { title: ["can't be blank"] } }
    });
    // Submitting a failed article throws in the common reducer, which reads
    // action.payload.article.slug without checking for an error (baseline
    // section 7, defect 5), so the error list is never shown.
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.getByRole('button', { name: 'Publish Article' }).click();

    await expect.poll(() => pageErrors).toEqual([expect.stringContaining("reading 'slug'")]);
    await expect(page).toHaveURL('/editor');
    await expect(page.locator('.error-messages')).toHaveCount(0);
  });
});

test.describe('editing an article', () => {
  test('the author edits an article from its page and sees the update', async ({ page, api }) => {
    await signedInAs(page, api, jake);
    const article = makeArticle({ slug: 'old-title', title: 'Old title', body: 'Old body', tagList: ['dragons'], author: jake });
    api.expect('GET', '/articles/old-title', { token: jake.token, response: { article } });
    api.expect('GET', '/articles/old-title/comments', { token: jake.token, response: { comments: [] } });
    await page.goto('/article/old-title');

    api.expect('GET', '/articles/old-title', { token: jake.token, response: { article } });
    await page.getByRole('link', { name: 'Edit Article' }).click();
    await expect(page).toHaveURL('/editor/old-title');
    await expect(page.getByPlaceholder('Article Title')).toHaveValue('Old title');
    await expect(page.getByPlaceholder("What's this article about?")).toHaveValue('Ever wonder how?');
    await expect(page.getByPlaceholder('Write your article (in markdown)')).toHaveValue('Old body');
    await expect(page.locator('.tag-list .tag-pill')).toHaveText(['dragons']);

    await page.getByPlaceholder('Article Title').fill('New title');
    await page.getByPlaceholder('Write your article (in markdown)').fill('New *body*');
    const tagInput = page.getByPlaceholder('Enter tags');
    await tagInput.fill('fire');
    await tagInput.press('Enter');

    const updated = { ...article, title: 'New title', body: 'New *body*', tagList: ['dragons', 'fire'] };
    api.expect('PUT', '/articles/old-title', {
      token: jake.token,
      body: { article: { title: 'New title', description: 'Ever wonder how?', body: 'New *body*', tagList: ['dragons', 'fire'] } },
      response: { article: updated }
    });
    api.expect('GET', '/articles/old-title', { token: jake.token, response: { article: updated } });
    api.expect('GET', '/articles/old-title/comments', { token: jake.token, response: { comments: [] } });
    await page.getByRole('button', { name: 'Publish Article' }).click();

    await expect(page).toHaveURL('/article/old-title');
    await expect(page.locator('.article-page .banner h1')).toHaveText('New title');
    await expect(body(page).locator('em')).toHaveText('body');
    await expect(page.locator('.article-content .tag-list li')).toHaveText(['dragons', 'fire']);
  });
});

test.describe('deleting an article', () => {
  test('the author deletes an article and returns home', async ({ page, api }) => {
    await signedInAs(page, api, jake);
    const article = makeArticle({ slug: 'doomed', title: 'Doomed', author: jake });
    api.expect('GET', '/articles/doomed', { token: jake.token, response: { article } });
    api.expect('GET', '/articles/doomed/comments', { token: jake.token, response: { comments: [] } });
    await page.goto('/article/doomed');

    api.expect('DELETE', '/articles/doomed', { token: jake.token, response: {} });
    api.expect('GET', '/tags', { token: jake.token, response: tags });
    api.expect('GET', '/articles/feed?limit=10&offset=0', { token: jake.token, response: { articles: [], articlesCount: 0 } });
    await page.getByRole('button', { name: 'Delete Article' }).click();

    await expect(page).toHaveURL('/');
    await expect(page.locator('.article-preview')).toHaveText('No articles are here... yet.');
  });

  test('other users see no edit or delete buttons', async ({ page, api }) => {
    await signedInAs(page, api, jake);
    const article = makeArticle({ author: anna });
    api.expect('GET', `/articles/${article.slug}`, { token: jake.token, response: { article } });
    api.expect('GET', `/articles/${article.slug}/comments`, { token: jake.token, response: { comments: [] } });
    await page.goto(`/article/${article.slug}`);

    await expect(page.locator('.article-page .banner h1')).toHaveText(article.title);
    await expect(page.getByText('Edit Article')).toHaveCount(0);
    await expect(page.getByText('Delete Article')).toHaveCount(0);
  });
});
