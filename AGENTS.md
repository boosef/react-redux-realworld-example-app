# AGENTS.md

Conduit: the RealWorld React + Redux front end (a Medium-style blog). It talks to the RealWorld API at `API_ROOT` in `src/agent.js`. There is no backend in this repo.

## Setup and commands

Node 22 (`.nvmrc`) and npm 10. Always install with `npm ci`.

| Task | Command |
| --- | --- |
| Dev server (port 4100) | `npm start` |
| Production build (`build/`) | `npm run build` |
| Lint | `npm run lint` |
| Unit tests | `npm test` |
| Browser tests (needs `npm run build` first, and `npx playwright install chromium` once) | `npm run test:e2e` |
| Check that no test request left the fixtures | `E2E_REQUEST_LOG=e2e-requests.jsonl npm run test:e2e && node e2e/request-summary.mjs e2e-requests.jsonl` |

CI (`.github/workflows/ci.yml`) runs all of these on every pull request. Run lint, unit tests, build and browser tests before you push.

## Constraints

- Stay on React 16, React Router 4, Redux 3 and react-redux 5. The code uses React 16 lifecycles (`componentWillMount`, `componentWillReceiveProps`) and `react-router-redux`. Upgrading any of these is a separate project (see "Known work for the React upgrade" below).
- JSX lives in `.js` files and compiles with the classic `React.createElement` runtime (see the plugin in `vite.config.mjs`). Import `React` in every file that uses JSX.
- `package.json` pins exact versions, and `.npmrc` has `save-exact=true`. Keep it that way, and commit `package-lock.json` with any dependency change.
- `vite.config.mjs` turns off the minifier's compress step on purpose: it rewrites DOMPurify's argument-copying loop into a form V8 runs several times slower, which made long articles render hundreds of milliseconds slower. Do not turn it back on without timing a long article.
- Tests must never reach the live API or any other network host. Browser tests answer every request from fixtures in `e2e/support/` and `e2e/static/`, and the fixtures check each request's method, URL, body and headers. Add a fixture for any new request.

## Lint

`eslint.config.mjs` runs on `src/` every rule Create React App 1.1.1 ran (`eslint-rules/react-app-rules.mjs`, same options and severities), on top of `@eslint/js` recommended. `npm run lint` passes `--max-warnings 0`, so a warning fails CI just as an error does. `eslint-rules/` also holds ports of two rules the current plugins no longer ship (`jsx-a11y/href-no-hash`, `flowtype/require-valid-file-annotation`). Fix lint problems in the code; do not relax the rules.

## Known work for the React upgrade

These lifecycles were renamed in React 16.9 (`UNSAFE_componentWillMount`, `UNSAFE_componentWillReceiveProps`) and are gone in React 17. `react/no-deprecated` reports the first 9; the last one is in a class that extends `Profile`, which the rule does not recognize as a component.

- `src/components/App.js`: `componentWillReceiveProps` (line 34), `componentWillMount` (line 42)
- `src/components/Article/index.js`: `componentWillMount` (line 22)
- `src/components/Editor.js`: `componentWillReceiveProps` (line 73), `componentWillMount` (line 83)
- `src/components/Home/index.js`: `componentWillMount` (line 31)
- `src/components/Profile.js`: `componentWillMount` (line 78)
- `src/components/Settings.js`: `componentWillMount` (line 41), `componentWillReceiveProps` (line 52)
- `src/components/ProfileFavorites.js`: `componentWillMount` (line 19)

Until then `eslint.config.mjs` pins `settings.react.version` to `16.8.0` so the rule does not report them. Remove that pin as part of the upgrade.

## Tests

- Unit tests: `src/**/*.test.js` (Vitest, node environment; `src/markdown.test.js` opts into jsdom).
- Browser tests: `e2e/*.spec.mjs` (Playwright, Chromium), against the production build served by `e2e/serve.mjs`.
- Some tests pin known defects as today's behavior, for example a failed article submission throwing in `src/reducers/common.js`, or stale responses not being dropped in `src/middleware.js`. Their names mention the defect. If you fix one of these, change its test on purpose in the same change.

## Markdown

Article bodies are rendered by `src/markdown.js`: a port of marked 0.3.19's parser (the version the app used to depend on, with `sanitize: true`), then DOMPurify. There is no markdown library dependency; do not add one without checking every difference against 0.3.19. Raw HTML in an article must stay escaped and shown as text.

- `src/markdown.fixtures.json` holds sample bodies with marked 0.3.19's output and the reviewed output of `src/markdown.js`. `src/markdown.test.js` fails if rendering drifts from either.
- Every intended difference from marked 0.3.19 is listed in `docs/decisions/markdown-rendering.md`. Add any new difference there, with a before/after example.
- `src/components/Article/ArticleBody.js` inserts the cleaned body as DOM nodes. Do not switch back to `dangerouslySetInnerHTML` or otherwise write the cleaned HTML out and parse it again: browsers keep at most 512 elements open while parsing, and a second parse arranges deeply nested content differently from the old app.
- The old parsing rules were rewritten as linear scans because the original regular expressions could take seconds on crafted input, and nesting is kept on explicit stacks instead of recursion so deep nesting cannot overflow the call stack. Keep new rules linear and non-recursive; the timing and nesting tests at the end of `src/markdown.test.js` cover the known inputs.
