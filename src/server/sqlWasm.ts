import * as fs from 'fs';
import * as path from 'path';
import type { SqlJsStatic } from 'sql.js';
import { setSqlLoader } from '../main/database/schema';

// sql.js runs SQLite as WebAssembly: a script (sql-wasm.js) and a binary (sql-wasm.wasm). The server is ONE
// bundled file (a Node single-executable program on the box) with no node_modules beside it, and bundling the
// script breaks it (a bundler rewrites the script's own "am I a module?" checks, and it then throws as soon as it
// starts). So the build keeps both files out of the bundle and embeds them as program assets (release-node-deb.yml
// `sea_assets`, names below); here the script is run with a real `module`, exactly as Node would load it.
// Run from source or from the plain bundle, both are read from beside the bundle or from node_modules instead.

export const SQL_JS_ASSET = 'sql-wasm-js';
export const SQL_WASM_ASSET = 'sql-wasm';

interface SeaModule {
  isSea(): boolean;
  getAsset(name: string, encoding?: string): ArrayBuffer | string;
}

type InitSqlJs = (config?: { wasmBinary?: Uint8Array }) => Promise<SqlJsStatic>;

function sea(): SeaModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('node:sea') as SeaModule;
    return mod.isSea() ? mod : null;
  } catch {
    return null;
  }
}

function firstFile(name: string): { file: string; bytes: Buffer } | null {
  const candidates = [
    path.join(__dirname, name),
    path.join(__dirname, '..', 'node_modules', 'sql.js', 'dist', name),
    path.join(__dirname, '..', '..', 'node_modules', 'sql.js', 'dist', name),
    path.join(__dirname, '..', '..', '..', 'node_modules', 'sql.js', 'dist', name),
  ];
  for (const file of candidates) {
    try {
      return { file, bytes: fs.readFileSync(file) };
    } catch {
      // try the next place
    }
  }
  return null;
}

function readAssets(): { script: string; wasm: Uint8Array; dir: string } {
  const s = sea();
  if (s) {
    return {
      script: String(s.getAsset(SQL_JS_ASSET, 'utf8')),
      wasm: new Uint8Array(s.getAsset(SQL_WASM_ASSET) as ArrayBuffer),
      dir: __dirname,
    };
  }
  const script = firstFile('sql-wasm.js');
  const wasm = firstFile('sql-wasm.wasm');
  if (!script || !wasm) throw new Error('sql.js was not found: expected sql-wasm.js and sql-wasm.wasm beside the program.');
  return { script: script.bytes.toString('utf8'), wasm: new Uint8Array(wasm.bytes), dir: path.dirname(script.file) };
}

let cached: InitSqlJs | null = null;

/** sql.js's `initSqlJs`, loaded from the program's assets (or from beside the bundle), with its WebAssembly handed over. */
export function loadInitSqlJs(): InitSqlJs {
  if (cached) return cached;
  const { script, wasm, dir } = readAssets();
  const mod: { exports: unknown } = { exports: {} };
  // The script is the library's own UMD file; give it the `module`, `exports` and `require` it expects.
  new Function('module', 'exports', 'require', '__dirname', '__filename', script)(mod, mod.exports, require, dir, path.join(dir, 'sql-wasm.js'));
  const init = mod.exports as InitSqlJs;
  cached = (config) => init({ ...config, wasmBinary: wasm });
  return cached;
}

/** Tells the database layer to start sql.js from the program's assets. Call once, before the first database is opened. */
export function loadSqlWasm(): void {
  const init = loadInitSqlJs();
  setSqlLoader(() => init());
}
