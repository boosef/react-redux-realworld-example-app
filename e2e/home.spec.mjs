import { test, expect, signedInAs } from './support/test.mjs';
import { jake, articlePage, tags } from './support/data.mjs';

const feedTab = page => page.locator('.feed-toggle .nav-link', { hasText: 'Your Feed' });
const globalTab = page => page.locator('.feed-toggle .nav-link', { hasText: 'Global Feed' });
const previews = page => page.locator('.article-preview');
const pageLinks = page => page.locator('.pagination .page-item');

test.describe('global feed', () => {
  test('signed out, the home page shows the banner, the global feed and popular tags', async ({ page, api }) => {
    api.expect('GET', '/tags', { response: tags });
    api.expect('GET', '/articles?limit=10&offset=0', { response: articlePage('global', 2) });

    await page.goto('/');

    await expect(page.locator('.banner h1')).toHaveText('conduit');
    await expect(page.locator('.banner p')).toHaveText('A place to share your knowledge.');
    await expect(feedTab(page)).toHaveCount(0);
    await expect(globalTab(page)).toHaveClass('nav-link active');
    await expect(page.locator('.sidebar .tag-pill')).toHaveText(['dragons', 'training', 'hello world&co']);

    await expect(previews(page)).toHaveCount(2);
    const first = previews(page).first();
    await expect(first.locator('.author')).toHaveText('anna');
    await expect(first.locator('.author')).toHaveAttribute('href', '/@anna');
    await expect(first.locator('.date')).toHaveText('Mon Jan 15 2024');
    await expect(first.locator('h1')).toHaveText('global article 1');
    await expect(first.locator('p')).toHaveText('About global 1');
    await expect(first.locator('.preview-link')).toHaveAttribute('href', '/article/global-1');
    await expect(first.locator('.tag-list li')).toHaveText(['global']);
    await expect(first.locator('button')).toHaveText('1');
    await expect(first.locator('button')).toHaveClass('btn btn-sm btn-outline-primary');
    await expect(pageLinks(page)).toHaveCount(0);
    await expect(page).toHaveURL('/');
  });

  test('an empty feed says there are no articles yet', async ({ page, api }) => {
    api.expect('GET', '/tags', { response: { tags: [] } });
    api.expect('GET', '/articles?limit=10&offset=0', { response: { articles: [], articlesCount: 0 } });

    await page.goto('/');

    await expect(page.locator('.article-preview')).toHaveText('No articles are here... yet.');
  });
});

test.describe('your feed', () => {
  test('signed in, the home page opens on your feed and can switch to the global feed and back', async ({ page, api }) => {
    await signedInAs(page, api, jake);
    api.expect('GET', '/tags', { token: jake.token, response: tags });
    api.expect('GET', '/articles/feed?limit=10&offset=0', { token: jake.token, response: articlePage('feed', 2) });

    await page.goto('/');

    await expect(page.locator('.banner')).toHaveCount(0);
    await expect(feedTab(page)).toHaveClass('nav-link active');
    await expect(globalTab(page)).toHaveClass('nav-link');
    await expect(previews(page).locator('h1')).toHaveText(['feed article 1', 'feed article 2']);

    api.expect('GET', '/articles?limit=10&offset=0', { token: jake.token, response: articlePage('global', 3) });
    await globalTab(page).click();
    await expect(globalTab(page)).toHaveClass('nav-link active');
    await expect(feedTab(page)).toHaveClass('nav-link');
    await expect(previews(page).locator('h1')).toHaveText(['global article 1', 'global article 2', 'global article 3']);

    api.expect('GET', '/articles/feed?limit=10&offset=0', { token: jake.token, response: articlePage('feed', 1) });
    await feedTab(page).click();
    await expect(feedTab(page)).toHaveClass('nav-link active');
    await expect(previews(page).locator('h1')).toHaveText(['feed article 1']);
    await expect(page).toHaveURL('/');
  });

  test('an empty feed says there are no articles yet', async ({ page, api }) => {
    await signedInAs(page, api, jake);
    api.expect('GET', '/tags', { token: jake.token, response: tags });
    api.expect('GET', '/articles/feed?limit=10&offset=0', { token: jake.token, response: { articles: [], articlesCount: 0 } });

    await page.goto('/');

    await expect(feedTab(page)).toHaveClass('nav-link active');
    await expect(page.locator('.article-preview')).toHaveText('No articles are here... yet.');
  });
});

test.describe('tag filter', () => {
  test('clicking a popular tag lists that tag\'s articles in a tag tab', async ({ page, api }) => {
    api.expect('GET', '/tags', { response: tags });
    api.expect('GET', '/articles?limit=10&offset=0', { response: articlePage('global', 2) });
    await page.goto('/');
    await expect(previews(page)).toHaveCount(2);

    api.expect('GET', '/articles?tag=dragons&limit=10&offset=0', { response: articlePage('dragons', 1) });
    await page.locator('.sidebar .tag-pill', { hasText: 'dragons' }).click();

    const tagTab = page.locator('.feed-toggle .nav-link', { hasText: 'dragons' });
    await expect(tagTab).toHaveClass('nav-link active');
    await expect(tagTab.locator('i')).toHaveClass('ion-pound');
    await expect(globalTab(page)).toHaveClass('nav-link');
    await expect(previews(page).locator('h1')).toHaveText(['dragons article 1']);

    api.expect('GET', '/articles?limit=10&offset=0', { response: articlePage('global', 2) });
    await globalTab(page).click();
    await expect(tagTab).toHaveCount(0);
    await expect(globalTab(page)).toHaveClass('nav-link active');
    await expect(previews(page)).toHaveCount(2);
    await expect(page).toHaveURL('/');
  });

  test('a tag with spaces and symbols is URL-encoded in the request', async ({ page, api }) => {
    api.expect('GET', '/tags', { response: tags });
    api.expect('GET', '/articles?limit=10&offset=0', { response: articlePage('global', 1) });
    await page.goto('/');
    await expect(previews(page)).toHaveCount(1);

    api.expect('GET', '/articles?tag=hello%20world%26co&limit=10&offset=0', { response: articlePage('symbols', 1) });
    await page.locator('.sidebar .tag-pill', { hasText: 'hello world&co' }).click();

    await expect(page.locator('.feed-toggle .nav-link.active')).toHaveText('hello world&co');
    await expect(previews(page).locator('h1')).toHaveText(['symbols article 1']);
  });
});

test.describe('pagination', () => {
  test('the global feed pages through articles ten at a time', async ({ page, api }) => {
    api.expect('GET', '/tags', { response: tags });
    api.expect('GET', '/articles?limit=10&offset=0', { response: articlePage('global', 10, { articlesCount: 25 }) });
    await page.goto('/');

    await expect(previews(page)).toHaveCount(10);
    await expect(pageLinks(page)).toHaveText(['1', '2', '3']);
    await expect(pageLinks(page).nth(0)).toHaveClass('page-item active');

    api.expect('GET', '/articles?limit=10&offset=10', {
      response: articlePage('global', 10, { start: 11, articlesCount: 25 })
    });
    await pageLinks(page).nth(1).locator('a').click();
    await expect(pageLinks(page).nth(1)).toHaveClass('page-item active');
    await expect(pageLinks(page).nth(0)).toHaveClass('page-item');
    await expect(previews(page).first().locator('h1')).toHaveText('global article 11');

    api.expect('GET', '/articles?limit=10&offset=20', {
      response: articlePage('global', 5, { start: 21, articlesCount: 25 })
    });
    await pageLinks(page).nth(2).locator('a').click();
    await expect(pageLinks(page).nth(2)).toHaveClass('page-item active');
    await expect(previews(page)).toHaveCount(5);
    await expect(previews(page).first().locator('h1')).toHaveText('global article 21');
    await expect(page).toHaveURL('/');
  });

  test('a tag filter pages through that tag\'s articles', async ({ page, api }) => {
    api.expect('GET', '/tags', { response: tags });
    api.expect('GET', '/articles?limit=10&offset=0', { response: articlePage('global', 2) });
    await page.goto('/');
    await expect(previews(page)).toHaveCount(2);

    api.expect('GET', '/articles?tag=dragons&limit=10&offset=0', {
      response: articlePage('dragons', 10, { articlesCount: 12 })
    });
    await page.locator('.sidebar .tag-pill', { hasText: 'dragons' }).click();
    await expect(pageLinks(page)).toHaveText(['1', '2']);

    api.expect('GET', '/articles?tag=dragons&limit=10&offset=10', {
      response: articlePage('dragons', 2, { start: 11, articlesCount: 12 })
    });
    await pageLinks(page).nth(1).locator('a').click();
    await expect(pageLinks(page).nth(1)).toHaveClass('page-item active');
    await expect(previews(page).locator('h1')).toHaveText(['dragons article 11', 'dragons article 12']);
  });
});

test.describe('page styling', () => {
  test('the Conduit stylesheet, icon font and web fonts load from their usual URLs', async ({ page, api }) => {
    api.expect('GET', '/tags', { response: tags });
    api.expect('GET', '/articles?limit=10&offset=0', { response: articlePage('global', 1) });
    await page.goto('/');
    await expect(previews(page)).toHaveCount(1);

    const hrefs = await page.locator('link[rel=stylesheet]').evaluateAll(links => links.map(l => l.getAttribute('href')));
    expect(hrefs).toEqual([
      '//demo.productionready.io/main.css',
      '//code.ionicframework.com/ionicons/2.0.1/css/ionicons.min.css',
      '//fonts.googleapis.com/css?family=Titillium+Web:700|Source+Serif+Pro:400,700|Merriweather+Sans:400,700|Source+Sans+Pro:400,300,600,700,300italic,400italic,600italic,700italic'
    ]);
    await expect(page.locator('.home-page .banner')).toHaveCSS('background-color', 'rgb(92, 184, 92)');
    await expect(page.locator('.navbar-brand')).toHaveCSS('color', 'rgb(92, 184, 92)');
    expect(await page.locator('.article-preview .ion-heart').evaluate(el => getComputedStyle(el, '::before').fontFamily))
      .toBe('Ionicons');
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.fonts.check('700 16px "Titillium Web"'))).toBe(true);
    expect(await page.evaluate(() => document.fonts.check('16px Ionicons'))).toBe(true);
  });
});
