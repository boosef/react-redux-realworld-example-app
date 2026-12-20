// Test fixtures for the browser flow tests.
//
// Every request the page makes goes through `context.route('**/*')`:
//   - the local build server (127.0.0.1) is passed through;
//   - the stylesheet, icon-font, web-font and avatar hosts are answered from
//     e2e/static/<host>/<path> (see e2e/static/SOURCES.md);
//   - the API host is answered by MockApi, which also checks each request's
//     method, URL, JSON body and Authorization header against what the test
//     declared with `api.expect(...)`;
//   - anything else is aborted.
// Any unexpected, mismatched or never-made request fails the test when the
// fixture tears down.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, inspect } from 'node:util';
import { test as base, expect } from '@playwright/test';

export { expect };

export const API_ROOT = 'https://conduit.productionready.io/api';
const API_ORIGIN = new URL(API_ROOT).origin;

const STATIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'static');
const STATIC_HOSTS = [
  'demo.productionready.io',
  'code.ionicframework.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'images.conduit.test'
];
const GOOGLE_FONTS_SEARCH =
  '?family=Titillium+Web:700|Source+Serif+Pro:400,700|Merriweather+Sans:400,700|' +
  'Source+Sans+Pro:400,300,600,700,300italic,400italic,600italic,700italic';

const CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.eot': 'application/vnd.ms-fontobject',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.png': 'image/png'
};

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type'
};

// An empty page on the app's origin, used to write local storage before the
// app loads. It never reaches the build server.
const BLANK_PAGE = '/__e2e__/blank';

const show = value => inspect(value, { depth: null, breakLength: Infinity });

export class MockApi {
  constructor() {
    this.expectations = [];
    this.problems = [];
    this.log = [];
  }

  // Declare a request the app must make. `path` is everything after the API
  // root, including the query string. `token` is the JWT the request must
  // carry as `Authorization: Token <jwt>` (null: no Authorization header).
  // `body` is the JSON body the request must send (undefined: no body).
  expect(method, path, { token = null, body, status = 200, response = {} } = {}) {
    this.expectations.push({ method, url: API_ROOT + path, token, body, status, response, used: false });
  }

  pending() {
    return this.expectations.filter(e => !e.used).map(e => `${e.method} ${e.url}`);
  }

  async handle(route) {
    const request = route.request();
    const method = request.method();
    const url = request.url();

    if (method === 'OPTIONS') {
      // CORS preflight sent by the browser itself, not an API call.
      this.log.push({ method, url, answeredBy: 'cors-preflight' });
      return route.fulfill({ status: 204, headers: CORS_HEADERS });
    }

    const expectation = this.expectations.find(e => !e.used && e.method === method && e.url === url);
    if (!expectation) {
      this.problems.push(`Unexpected API request: ${method} ${url}`);
      this.log.push({ method, url, answeredBy: 'mock-api', status: 500, problem: 'unexpected' });
      return route.fulfill({
        status: 500,
        headers: CORS_HEADERS,
        contentType: 'application/json',
        body: JSON.stringify({ errors: { test: ['unexpected request'] } })
      });
    }
    expectation.used = true;

    const problems = [];
    const headers = await request.allHeaders();
    const expectedAuthorization = expectation.token ? `Token ${expectation.token}` : undefined;
    if (headers.authorization !== expectedAuthorization) {
      problems.push(`Authorization header: expected ${show(expectedAuthorization)}, got ${show(headers.authorization)}`);
    }

    const raw = request.postData();
    let body;
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch (e) {
        body = raw;
      }
    }
    if (!isDeepStrictEqual(body, expectation.body)) {
      problems.push(`body: expected ${show(expectation.body)}, got ${show(body)}`);
    }
    if (expectation.body !== undefined && !/^application\/json/.test(headers['content-type'] || '')) {
      problems.push(`Content-Type: expected application/json, got ${show(headers['content-type'])}`);
    }

    if (problems.length) {
      this.problems.push(`${method} ${url}: ${problems.join('; ')}`);
      this.log.push({ method, url, answeredBy: 'mock-api', status: 500, problem: problems.join('; ') });
      return route.fulfill({
        status: 500,
        headers: CORS_HEADERS,
        contentType: 'application/json',
        body: JSON.stringify({ errors: { test: ['request did not match the fixture'] } })
      });
    }

    this.log.push({ method, url, answeredBy: 'mock-api', status: expectation.status });
    return route.fulfill({
      status: expectation.status,
      headers: CORS_HEADERS,
      contentType: 'application/json',
      body: JSON.stringify(expectation.response)
    });
  }
}

async function serveStatic(route, url, api) {
  let file = path.join(STATIC_DIR, url.hostname, decodeURIComponent(url.pathname));
  if (url.hostname === 'fonts.googleapis.com' && decodeURIComponent(url.search) !== GOOGLE_FONTS_SEARCH) {
    file = null;
  }
  if (!file || !file.startsWith(STATIC_DIR + path.sep) || !fs.existsSync(file)) {
    api.problems.push(`No local copy for ${url.href}`);
    api.log.push({ method: route.request().method(), url: url.href, answeredBy: 'blocked' });
    return route.abort('blockedbyclient');
  }
  const type = url.hostname === 'fonts.googleapis.com'
    ? CONTENT_TYPES['.css']
    : CONTENT_TYPES[path.extname(file)] || 'application/octet-stream';
  api.log.push({ method: route.request().method(), url: url.href, answeredBy: 'local-copy' });
  return route.fulfill({
    status: 200,
    headers: { 'access-control-allow-origin': '*' },
    contentType: type,
    body: fs.readFileSync(file)
  });
}

export const test = base.extend({
  api: [async ({ context, baseURL }, use, testInfo) => {
    const api = new MockApi();
    const appOrigin = new URL(baseURL).origin;

    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === appOrigin && url.pathname === BLANK_PAGE) {
        return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>blank</title>' });
      }
      if (url.origin === appOrigin) {
        api.log.push({ method: route.request().method(), url: url.href, answeredBy: 'local-build' });
        return route.continue();
      }
      if (url.origin === API_ORIGIN && url.href.startsWith(API_ROOT + '/')) {
        return api.handle(route);
      }
      if (STATIC_HOSTS.includes(url.hostname)) {
        return serveStatic(route, url, api);
      }
      api.problems.push(`Request to an unexpected host: ${route.request().method()} ${url.href}`);
      api.log.push({ method: route.request().method(), url: url.href, answeredBy: 'blocked' });
      return route.abort('blockedbyclient');
    });

    await use(api);

    try {
      await expect.poll(() => api.pending(), {
        message: 'API requests the test expected but the app never made',
        timeout: 5000
      }).toEqual([]);
      expect(api.problems, 'unexpected or mismatched requests').toEqual([]);
    } finally {
      await testInfo.attach('requests.json', {
        body: JSON.stringify(api.log, null, 2),
        contentType: 'application/json'
      });
      if (process.env.E2E_REQUEST_LOG) {
        const lines = api.log.map(entry => JSON.stringify({ test: testInfo.titlePath.slice(1).join(' > '), ...entry }));
        fs.appendFileSync(process.env.E2E_REQUEST_LOG, lines.map(l => l + '\n').join(''));
      }
    }
  }, { auto: true }]
});

// Put a JWT in local storage the way the app does after signing in, before the
// app first loads, and declare the GET /user call the app makes on start.
export async function signedInAs(page, api, user) {
  await page.goto(BLANK_PAGE);
  await page.evaluate(token => window.localStorage.setItem('jwt', token), user.token);
  api.expect('GET', '/user', { token: user.token, response: { user } });
}
