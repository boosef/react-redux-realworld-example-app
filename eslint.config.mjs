import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: ['build/', 'coverage/', 'playwright-report/', 'test-results/', 'compare/']
  },
  js.configs.recommended,
  {
    // Matches what Create React App's eslint-config-react-app enforced on
    // this code before the move to Vite.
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
    files: ['src/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: {
        ...globals.browser,
        // Replaced at build time by vite.config.mjs (`define`) and Vite.
        global: 'readonly',
        process: 'readonly'
      }
    }
  },
  {
    files: ['e2e/**/*.mjs', '*.config.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser }
    }
  }
];
