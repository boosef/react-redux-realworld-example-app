import { defineConfig, transformWithOxc } from 'vite';
import react from '@vitejs/plugin-react';

// The app keeps JSX in .js files, as Create React App allowed. Vite only
// parses JSX in .jsx/.tsx, so compile JSX in src/**/*.js first, with the
// classic React.createElement runtime that CRA 1 used.
const jsxInJs = command => ({
  name: 'conduit:jsx-in-js',
  enforce: 'pre',
  async transform(code, id) {
    if (!/\/src\/.*\.js$/.test(id.split('?')[0])) {
      return null;
    }
    const result = await transformWithOxc(code, id, {
      lang: 'jsx',
      jsx: { runtime: 'classic', development: command === 'serve' }
    });
    return { code: result.code, map: result.map };
  }
});

export default defineConfig(({ command }) => ({
  plugins: [jsxInJs(command), react()],
  // Code written for webpack 3 reads `global` (src/agent.js,
  // src/components/Home/index.js), which webpack mapped to window.
  define: {
    global: 'globalThis'
  },
  optimizeDeps: {
    rolldownOptions: {
      moduleTypes: { '.js': 'jsx' }
    }
  },
  server: {
    port: 4100
  },
  build: {
    outDir: 'build',
    sourcemap: true
  },
  test: {
    include: ['src/**/*.test.js'],
    environment: 'node'
  }
}));
