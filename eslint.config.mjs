import js from '@eslint/js';
import globals from 'globals';
import { fixupPluginRules } from '@eslint/compat';
import react from 'eslint-plugin-react';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import importX from 'eslint-plugin-import-x';
import hrefNoHash from './eslint-rules/href-no-hash.mjs';
import requireValidFileAnnotation from './eslint-rules/require-valid-file-annotation.mjs';
import { craRules } from './eslint-rules/react-app-rules.mjs';

export default [
  {
    ignores: ['build/', 'coverage/', 'playwright-report/', 'test-results/', 'compare/']
  },
  js.configs.recommended,
  {
    rules: {
      'no-unused-vars': ['error', {
        args: 'none',
        caughtErrors: 'none',
        ignoreRestSiblings: true,
        // JSX compiles to React.createElement (classic runtime), so React
        // must be imported wherever JSX is used.
        varsIgnorePattern: '^React$'
      }],
      'no-case-declarations': 'off'
    }
  },
  {
    // The rules Create React App 1.1.1 (eslint-config-react-app 2.1.0) ran on
    // src/ before the move to Vite, with the same options and severities.
    // `npm run lint` passes --max-warnings 0, so warnings fail CI the way
    // CRA's build did under CI=true.
    files: ['src/**/*.js'],
    plugins: {
      // eslint-plugin-react and eslint-plugin-jsx-a11y call context methods
      // that ESLint 10 removed; fixupPluginRules adds them back.
      react: fixupPluginRules(react),
      'jsx-a11y': fixupPluginRules({
        ...jsxA11y,
        rules: { ...jsxA11y.rules, 'href-no-hash': hrefNoHash }
      }),
      // eslint-plugin-import does not support ESLint 10; import-x is its
      // maintained fork with the same rules, registered under the old name.
      import: importX,
      flowtype: { rules: { 'require-valid-file-annotation': requireValidFileAnnotation } }
    },
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      // CRA's environments: browser, commonjs, es6, jest, node.
      globals: {
        ...globals.browser,
        ...globals.commonjs,
        ...globals.es2015,
        ...globals.jest,
        ...globals.node
      }
    },
    // react/no-deprecated judges code against this React version. The app
    // runs React 16.14, but CRA's plugin (2017) predates the 16.9 renames of
    // componentWillMount and componentWillReceiveProps, so CRA never reported
    // them. Pinning 16.8.0 keeps every deprecation CRA reported while the 9
    // existing lifecycle uses wait for the React upgrade (see AGENTS.md).
    // Remove the pin as part of that upgrade.
    settings: { react: { version: '16.8.0' } },
    rules: craRules
  },
  {
    files: ['e2e/**/*.mjs', '*.config.mjs', 'eslint-rules/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser }
    }
  }
];
