import { defineConfig } from 'vite';
import path from 'path';
import fs from 'fs';

// `npm run build:server`: the headless server as ONE CommonJS file, dist/server/sweeper-server.cjs, with every
// npm dependency inlined (Node built-ins stay external; no native addons). It is the input of KVG_Standards'
// release-node-deb.yml, which wraps it in a single-executable program. APP_VERSION (set by that workflow) is baked
// in; "0.0.0-dev" otherwise. Nothing in this build may import Electron (tests/serverBundle.test.ts).
// sql.js is NOT bundled: its script and WebAssembly are copied next to the bundle (dist/server/sql-wasm.js and
// sql-wasm.wasm). The .deb embeds both in the program (sea_assets) and src/server/sqlWasm.ts loads them; running the
// bundle with plain node finds them beside itself. (Bundling the script breaks it: see src/server/sqlWasm.ts.)
export const SERVER_ENTRY = 'src/server/entry.ts';

export function serverBuildConfig(outDir = 'dist/server', version = process.env.APP_VERSION || '0.0.0-dev') {
  return {
    configFile: false as const,
    root: __dirname,
    publicDir: false as const,
    logLevel: 'warn' as const,
    define: { 'process.env.APP_VERSION': JSON.stringify(version) },
    resolve: { alias: { '@shared': path.resolve(__dirname, './src/shared') } },
    // sql.js is only a type here (never imported as a value by the server), so nothing of it is bundled.
    ssr: { noExternal: true as const, target: 'node' as const },
    plugins: [
      {
        name: 'copy-sql-wasm',
        closeBundle() {
          fs.mkdirSync(path.resolve(__dirname, outDir), { recursive: true });
          for (const name of ['sql-wasm.js', 'sql-wasm.wasm']) {
            fs.copyFileSync(path.resolve(__dirname, 'node_modules/sql.js/dist', name), path.resolve(__dirname, outDir, name));
          }
        },
      },
    ],
    build: {
      ssr: SERVER_ENTRY,
      outDir,
      emptyOutDir: true,
      target: 'node22',
      minify: false,
      sourcemap: false,
      rollupOptions: {
        output: {
          format: 'cjs' as const,
          entryFileNames: 'sweeper-server.cjs',
          inlineDynamicImports: true,
        },
      },
    },
  };
}

export default defineConfig(serverBuildConfig());
