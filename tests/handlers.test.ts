// The shared handler table is what both the desktop app (Electron IPC) and the headless server (HTTP) answer.
// Everything here uses a temporary database and made-up data; nothing touches the network or a real database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHandlers } from '../src/main/core/handlers';
import { createServices } from '../src/main/core/services';
import initSqlJs from 'sql.js';
import { initDatabase, saveDatabase, setAtomicSave, setSqlLoader } from '../src/main/database/schema';

setSqlLoader(() => initSqlJs());
import { AccessUrlKeeper, SimplefinStore } from '../src/main/simplefin/store';

// Channels that only exist in the desktop app (main.ts registers them itself): they need Electron.
const DESKTOP_ONLY = new Set([
  'dbLocation:get',
  'dbLocation:browseExisting',
  'dbLocation:browseNew',
  'dbLocation:set',
  'dbLocation:resetToDefault',
  'app:getVersion',
  'updates:check',
  'mode:get',
  'mode:openChooser',
]);

const plainKeeper: AccessUrlKeeper = {
  managedExternally: false,
  isAvailable: () => true,
  seal: (url) => Buffer.from(url).toString('base64'),
  open: (sealed) => (typeof sealed === 'string' ? Buffer.from(sealed, 'base64').toString() : null),
};

async function makeServices(dir: string) {
  const db = await initDatabase(path.join(dir, 'sweeper.db'));
  const store = new SimplefinStore(path.join(dir, 'simplefin.json'), plainKeeper);
  return { db, services: createServices(db, store, () => undefined) };
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sweeper-test-'));
}

test('every channel the preload invokes is either a shared handler or a known desktop-only one', async () => {
  const dir = tempDir();
  try {
    const { services } = await makeServices(dir);
    const handlers = createHandlers(services);
    const preload = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'preload.ts'), 'utf8');
    const invoked = [...preload.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((m) => m[1]);
    assert.ok(invoked.length > 60, 'the preload should list the app API');
    for (const channel of new Set(invoked)) {
      assert.ok(
        channel in handlers || DESKTOP_ONLY.has(channel),
        `${channel} is invoked by the page but has no handler`
      );
    }
    for (const channel of Object.keys(handlers)) {
      assert.ok(!DESKTOP_ONLY.has(channel), `${channel} is desktop-only and must not be in the shared table`);
      assert.match(channel, /^[a-zA-Z]+:[a-zA-Z]+$/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('shared handlers work on a fresh database and are saved to the file', async () => {
  const dir = tempDir();
  try {
    const { services } = await makeServices(dir);
    const handlers = createHandlers(services);
    assert.deepEqual(await handlers['accounts:getAll'](), []);
    const created = (await handlers['accounts:create']({ friendlyName: 'Test Payee' })) as { id: string };
    const all = (await handlers['accounts:getAll']()) as { id: string }[];
    assert.equal(all.length, 1);
    assert.equal(all[0].id, created.id);
    // Import rules are seeded the first time, as in the desktop app.
    const rules = (await handlers['importRules:getAll']()) as unknown[];
    assert.ok(rules.length > 0);
    assert.ok(fs.statSync(path.join(dir, 'sweeper.db')).size > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('atomic save leaves one complete file and no temporary file behind', async () => {
  const dir = tempDir();
  try {
    const { db } = await makeServices(dir);
    setAtomicSave(true);
    try {
      saveDatabase(db);
      saveDatabase(db);
    } finally {
      setAtomicSave(false);
    }
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
    const again = await initDatabase(path.join(dir, 'sweeper.db'));
    assert.ok(again.exec('SELECT COUNT(*) FROM accounts').length > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the SimpleFIN store keeps its state in a file and the access URL only through the keeper', () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'simplefin.json');
    const store = new SimplefinStore(file, plainKeeper);
    assert.equal(store.getConnection(), null);
    store.saveNewConnection('https://demo-user:demo-pass@bridge.example.test/simplefin', [
      { id: 'a1', name: 'Checking', orgName: null },
    ]);
    assert.equal(store.getAccessUrl(), 'https://demo-user:demo-pass@bridge.example.test/simplefin');
    // The access URL is not readable from the connection state handed to the rest of the app.
    assert.equal(JSON.stringify(store.getConnection()).includes('demo-pass'), false);
    assert.equal(fs.readFileSync(file, 'utf8').includes('demo-pass'), false); // sealed, not plain
    assert.deepEqual(store.getConnection()?.selectedAccountIds, ['a1']);
    store.deleteConnection();
    assert.equal(store.getConnection(), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an externally managed credential (the server) is never written to the state file', () => {
  const dir = tempDir();
  try {
    let current: string | null = null;
    const external: AccessUrlKeeper = {
      managedExternally: true,
      isAvailable: () => current !== null,
      seal: () => {
        throw new Error('not allowed');
      },
      open: () => current,
    };
    const file = path.join(dir, 'simplefin.json');
    const store = new SimplefinStore(file, external);
    assert.equal(store.getConnection(), null); // no credential from the vault: not connected
    current = 'https://demo-user:demo-pass@bridge.example.test/simplefin';
    assert.ok(store.getConnection(), 'connected as soon as the vault provides a credential');
    assert.equal(store.getAccessUrl(), current);
    store.updateConnection({ selectedAccountIds: ['a1'], lastAttemptAt: '2026-01-01T00:00:00.000Z' });
    assert.equal(fs.readFileSync(file, 'utf8').includes('demo-pass'), false);
    assert.deepEqual(store.getConnection()?.selectedAccountIds, ['a1']);
    assert.throws(() => store.saveNewConnection(current as string, []));
    current = null; // the vault removes it: not connected, whatever the state file says
    assert.equal(store.getConnection(), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
