// The headless server, started for real on a loopback port with a temporary data folder. Every name, password and
// credential here is made up; nothing reaches the network (the SimpleFIN host in the fake access URL is never called).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { parseServerConfig, ServerConfig, ConfigError, applyEnvFile } from '../src/server/config';
import { startServer, RunningServer } from '../src/server/server';
import { AuthStore, validatePassword } from '../src/server/password';
import { runBackup, BackupError } from '../src/server/backup';

const PASSWORD = 'correct horse battery staple';
const FAKE_ACCESS_URL = 'https://demo-user:demo-pass@bridge.example.test/simplefin';

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  json: () => any;
}

function request(
  port: number,
  method: string,
  url: string,
  opts: { body?: unknown; cookie?: string; csrf?: boolean; headers?: Record<string, string> } = {}
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(payload));
    }
    if (opts.cookie) headers.Cookie = opts.cookie;
    if (opts.csrf !== false && method === 'POST') {
      headers['X-Sweeper'] = '1';
      headers.Origin = `http://127.0.0.1:${port}`;
    }
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body, json: () => JSON.parse(body) });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

interface Harness {
  dir: string;
  config: ServerConfig;
  server: RunningServer;
  port: number;
  cleanup: () => Promise<void>;
}

async function harness(env: Record<string, string> = {}, setPassword = true): Promise<Harness> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweeper-server-test-'));
  const webDir = path.join(dir, 'web');
  fs.mkdirSync(path.join(webDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>Sweeper</title>');
  fs.writeFileSync(path.join(webDir, 'manifest.webmanifest'), '{}');
  fs.writeFileSync(path.join(webDir, 'assets', 'app.js'), 'console.log(1)');
  const config = parseServerConfig({
    SWEEPER_SERVER_DATA_DIR: path.join(dir, 'data'),
    SWEEPER_SERVER_WEB_DIR: webDir,
    SWEEPER_SERVER_PORT: '1024', // replaced below: port 0 is not a valid setting, but the test needs a free one
    SWEEPER_SERVER_SIMPLEFIN_ACCESS_URL_FILE: path.join(dir, 'access-url'),
    ...env,
  });
  config.port = 0; // let the OS pick a free port
  fs.mkdirSync(config.dataDir, { recursive: true });
  if (setPassword) await new AuthStore(config.dataDir).set(PASSWORD);
  const server = await startServer(config, () => undefined);
  return {
    dir,
    config,
    server,
    port: server.address.port,
    cleanup: async () => {
      await server.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function signIn(h: Harness): Promise<string> {
  const res = await request(h.port, 'POST', '/api/login', { body: { password: PASSWORD } });
  assert.equal(res.status, 200);
  const cookie = String(res.headers['set-cookie']?.[0] ?? '').split(';')[0];
  assert.match(cookie, /^sweeper_session=[A-Za-z0-9_-]{43}$/);
  return cookie;
}

test('nothing but the page, its icons and /healthz is reachable without signing in', async () => {
  const h = await harness();
  try {
    const health = await request(h.port, 'GET', '/healthz');
    assert.equal(health.status, 200);
    assert.deepEqual(health.json(), { status: 'ok', server_version: '0.0.0-dev' });

    assert.equal((await request(h.port, 'GET', '/')).status, 200);
    assert.equal((await request(h.port, 'GET', '/manifest.webmanifest')).status, 200);

    // Every data call is refused: with no session, with a made-up session, and as a GET.
    const rpc = '/api/rpc/transactions%3AgetAll';
    assert.equal((await request(h.port, 'POST', rpc, { body: [] })).status, 401);
    assert.equal((await request(h.port, 'POST', rpc, { body: [], cookie: `sweeper_session=${'a'.repeat(43)}` })).status, 401);
    assert.equal((await request(h.port, 'GET', rpc)).status, 405);
    assert.equal((await request(h.port, 'GET', '/api/events')).status, 401);
    assert.equal((await request(h.port, 'POST', '/api/logout', { body: [] })).status, 401);
  } finally {
    await h.cleanup();
  }
});

test('sign-in: wrong password, rate limit, then the right one gives a locked-down session cookie', async () => {
  const h = await harness();
  try {
    const wrong = await request(h.port, 'POST', '/api/login', { body: { password: 'not the password' } });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers['set-cookie'], undefined);

    // Cross-site and header-less posts are refused before the password is even looked at.
    assert.equal((await request(h.port, 'POST', '/api/login', { body: { password: PASSWORD }, csrf: false })).status, 403);
    assert.equal(
      (await request(h.port, 'POST', '/api/login', { body: { password: PASSWORD }, headers: { 'X-Sweeper': '1', Origin: 'https://evil.example' }, csrf: false })).status,
      403
    );

    const ok = await request(h.port, 'POST', '/api/login', { body: { password: PASSWORD } });
    assert.equal(ok.status, 200);
    const setCookie = String(ok.headers['set-cookie']?.[0]);
    for (const part of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(setCookie.includes(part), part);
    assert.equal(ok.headers['cache-control'], 'no-store');
    assert.ok(String(ok.headers['content-security-policy']).includes("default-src 'none'"));
  } finally {
    await h.cleanup();
  }
});

test('five wrong passwords lock the sign-in out for a while, even for the right password', async () => {
  const h = await harness();
  try {
    for (let i = 0; i < 5; i++) {
      assert.equal((await request(h.port, 'POST', '/api/login', { body: { password: `wrong ${i}` } })).status, 401);
    }
    const locked = await request(h.port, 'POST', '/api/login', { body: { password: PASSWORD } });
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers['retry-after']) > 0);
  } finally {
    await h.cleanup();
  }
});

test('with no password set, nobody can sign in and the message says how to set one', async () => {
  const h = await harness({}, false);
  try {
    assert.equal(h.server.hasPassword(), false);
    const res = await request(h.port, 'POST', '/api/login', { body: { password: PASSWORD } });
    assert.equal(res.status, 503);
    assert.match(res.json().error, /set-password/);
  } finally {
    await h.cleanup();
  }
});

test('signed in, the app API works over HTTP and unknown channels do not exist', async () => {
  const h = await harness();
  try {
    const cookie = await signIn(h);
    const call = (channel: string, args: unknown[] = []) =>
      request(h.port, 'POST', `/api/rpc/${encodeURIComponent(channel)}`, { body: args, cookie });

    assert.deepEqual((await call('accounts:getAll')).json(), { ok: true, result: [] });
    const created = (await call('accounts:create', [{ friendlyName: 'Test Payee' }])).json();
    assert.equal(created.ok, true);
    assert.equal((await call('accounts:getAll')).json().result.length, 1);
    assert.equal((await call('app:getVersion')).json().result, '0.0.0-dev');
    assert.equal((await call('updates:check')).json().result.status, 'unsupported');

    // A handler's own error comes back readable; a channel that is not in the table (or is desktop-only) is unknown.
    assert.equal((await call('accounts:update', ['no-such-id', { friendlyName: 'x' }])).status, 500);
    assert.equal((await call('dbLocation:set', ['/etc/passwd'])).status, 404);
    assert.equal((await call('constructor')).status, 404);
    assert.equal((await call('__proto__')).status, 404);

    // The save reached the file (atomically: no leftover temporary file).
    assert.ok(fs.statSync(path.join(h.config.dataDir, 'sweeper.db')).size > 0);
    assert.deepEqual(fs.readdirSync(h.config.dataDir).filter((f) => f.endsWith('.tmp')), []);

    // Signing out ends the session.
    assert.equal((await request(h.port, 'POST', '/api/logout', { body: [], cookie })).status, 200);
    assert.equal((await call('accounts:getAll')).status, 401);
  } finally {
    await h.cleanup();
  }
});

test('the SimpleFIN credential comes from the vault file, is re-read every time, and is never shown or stored', async () => {
  const h = await harness();
  try {
    const cookie = await signIn(h);
    const call = async (channel: string, args: unknown[] = []) =>
      (await request(h.port, 'POST', `/api/rpc/${encodeURIComponent(channel)}`, { body: args, cookie })).json();
    const accessFile = path.join(h.dir, 'access-url');

    let status = (await call('simplefin:getStatus')).result;
    assert.equal(status.connected, false);
    assert.equal(status.credentialManagedByServer, true);

    fs.writeFileSync(accessFile, FAKE_ACCESS_URL + '\n');
    status = (await call('simplefin:getStatus')).result;
    assert.equal(status.connected, true, 'a credential that appears is picked up with no restart');
    assert.equal(JSON.stringify(status).includes('demo-pass'), false);

    // The page can neither enter a setup token nor disconnect: both are refused with an explanation.
    const connect = await call('simplefin:connect', ['aHR0cHM6Ly9icmlkZ2UuZXhhbXBsZS50ZXN0L2NsYWlt']);
    assert.equal(connect.ok, false);
    assert.match(connect.error, /secrets vault/);
    assert.equal((await call('simplefin:disconnect')).ok, false);

    // Choosing accounts is state, saved in the data folder, and the credential is in no file the server wrote.
    await call('simplefin:setSelectedAccounts', [['unknown']]);
    for (const name of fs.readdirSync(h.config.dataDir)) {
      const text = fs.readFileSync(path.join(h.config.dataDir, name)).toString('latin1');
      assert.equal(text.includes('demo-pass'), false, `${name} must not hold the credential`);
    }

    fs.rmSync(accessFile);
    assert.equal((await call('simplefin:getStatus')).result.connected, false, 'removed from the vault means not connected');
  } finally {
    await h.cleanup();
  }
});

test('the server will not listen anywhere but loopback unless told so on purpose', () => {
  assert.throws(() => parseServerConfig({ SWEEPER_SERVER_HOST: '0.0.0.0' }), ConfigError);
  assert.throws(() => parseServerConfig({ SWEEPER_SERVER_HOST: '192.168.1.5' }), ConfigError);
  assert.throws(() => parseServerConfig({ SWEEPER_SERVER_HOST: 'holocron.example.test' }), ConfigError);
  assert.equal(parseServerConfig({ SWEEPER_SERVER_HOST: '::1' }).host, '::1');
  assert.equal(parseServerConfig({}).host, '127.0.0.1');
  assert.equal(parseServerConfig({}).port, 8770);
  assert.equal(parseServerConfig({ SWEEPER_SERVER_HOST: '0.0.0.0', SWEEPER_SERVER_ALLOW_NON_LOOPBACK: '1' }).host, '0.0.0.0');
  assert.throws(() => parseServerConfig({ SWEEPER_SERVER_PORT: '80' }), ConfigError);
  assert.throws(() => parseServerConfig({ SWEEPER_SERVER_DATA_DIR: 'relative/path' }), ConfigError);
});

test('an allow list of Tailscale logins turns everyone else away, the page included', async () => {
  const h = await harness({ SWEEPER_SERVER_ALLOWED_LOGINS: 'owner@example.test' });
  try {
    assert.equal((await request(h.port, 'GET', '/')).status, 403);
    assert.equal((await request(h.port, 'GET', '/', { headers: { 'Tailscale-User-Login': 'someone@example.test' } })).status, 403);
    assert.equal((await request(h.port, 'GET', '/', { headers: { 'Tailscale-User-Login': 'Owner@Example.test' } })).status, 200);
    assert.equal((await request(h.port, 'GET', '/healthz')).status, 200, 'the loopback health probe has no Tailscale header');
  } finally {
    await h.cleanup();
  }
});

test('static files cannot escape the web folder', async () => {
  const h = await harness();
  try {
    for (const url of ['/../data/sweeper.db', '/..%2fdata%2fsweeper.db', '/%2e%2e/data/sweeper.db', '/assets/../../data/sweeper.db']) {
      const res = await request(h.port, 'GET', url);
      assert.notEqual(res.status, 200, url);
      assert.equal(res.body.includes('SQLite format'), false, url);
    }
  } finally {
    await h.cleanup();
  }
});

test('passwords: short ones are refused and only a hash is stored', async () => {
  assert.match(validatePassword('short') ?? '', /at least/);
  assert.equal(validatePassword(PASSWORD), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweeper-auth-test-'));
  try {
    const store = new AuthStore(dir);
    assert.equal(store.isPasswordSet(), false);
    await assert.rejects(store.set('short'));
    await store.set(PASSWORD);
    assert.equal(await store.check(PASSWORD), true);
    assert.equal(await store.check(PASSWORD + 'x'), false);
    const stored = fs.readFileSync(path.join(dir, 'auth.json'), 'utf8');
    assert.equal(stored.includes(PASSWORD), false);
    assert.match(stored, /scrypt\$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('backup writes one checked copy, prunes only its own old files, and refuses when the drive is missing', async () => {
  const h = await harness();
  try {
    const cookie = await signIn(h);
    await request(h.port, 'POST', '/api/rpc/accounts%3Acreate', { body: [{ friendlyName: 'Test Payee' }], cookie });

    const noFolder = { ...h.config, backupDir: null };
    await assert.rejects(runBackup(noFolder), BackupError);
    const missing = { ...h.config, backupDir: path.join(h.dir, 'not-there') };
    await assert.rejects(runBackup(missing), /does not exist/);
    assert.equal(fs.existsSync(path.join(h.dir, 'not-there')), false, 'it never creates the backup folder');
    await assert.rejects(runBackup({ ...h.config, backupDir: h.dir, backupRequireMount: path.join(h.dir, 'data') }), /not mounted/);

    const out = path.join(h.dir, 'backups');
    fs.mkdirSync(out);
    const old = path.join(out, 'sweeper-2020-01-01-0300.db');
    const foreign = path.join(out, 'notes.txt');
    fs.writeFileSync(old, 'x');
    fs.writeFileSync(foreign, 'keep me');
    const longAgo = new Date('2020-01-01T03:00:00Z');
    fs.utimesSync(old, longAgo, longAgo);
    fs.utimesSync(foreign, longAgo, longAgo);

    const result = await runBackup({ ...h.config, backupDir: out });
    assert.ok(result.bytes > 0);
    assert.equal(result.pruned, 1);
    assert.equal(fs.existsSync(old), false);
    assert.equal(fs.existsSync(foreign), true, 'a file the command did not make is never deleted');
    assert.deepEqual(fs.readdirSync(out).filter((f) => f.startsWith('.')), [], 'no temporary file is left');
    assert.match(path.basename(result.file), /^sweeper-\d{4}-\d{2}-\d{2}-\d{4}\.db$/);
    assert.ok(fs.statSync(result.file).size > 0);
  } finally {
    await h.cleanup();
  }
});

test('the web identity: icons are the right size, opaque, linked from the page and listed in the manifest', () => {
  const root = path.join(__dirname, '..', '..');
  const png = (file: string) => {
    const b = fs.readFileSync(path.join(root, 'public', file));
    assert.equal(b.subarray(1, 4).toString('ascii'), 'PNG', file);
    // IHDR: width, height, bit depth, colour type (2 = RGB, 6 = RGB with alpha).
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), colorType: b[25] };
  };
  const touch = png('apple-touch-icon.png');
  assert.deepEqual([touch.w, touch.h], [180, 180]);
  assert.equal(touch.colorType, 2, 'the apple-touch-icon must have no alpha channel (iOS paints transparency black)');
  assert.deepEqual([png('icon-192.png').w, png('icon-512.png').w, png('icon-512-maskable.png').w, png('favicon-32.png').w], [192, 512, 512, 32]);
  assert.ok(fs.statSync(path.join(root, 'public', 'favicon.ico')).size > 100);

  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  for (const needle of [
    'rel="apple-touch-icon"',
    'rel="manifest"',
    'rel="icon"',
    'name="apple-mobile-web-app-capable"',
    'name="mobile-web-app-capable"',
    'name="apple-mobile-web-app-title" content="Sweeper"',
    'name="apple-mobile-web-app-status-bar-style"',
    'name="theme-color"',
    'name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"',
  ]) {
    assert.ok(html.includes(needle), needle);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'public', 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.name, 'Sweeper');
  assert.equal(manifest.display, 'standalone');
  const sizes = manifest.icons.map((i: { sizes: string; purpose?: string }) => `${i.sizes}${i.purpose ? ':' + i.purpose : ''}`);
  assert.deepEqual(sizes, ['192x192', '512x512', '512x512:maskable']);
  for (const icon of manifest.icons as { src: string }[]) assert.ok(fs.existsSync(path.join(root, 'public', icon.src)), icon.src);
});

test('a hand-run command reads the settings file the service uses, without overriding the real environment', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweeper-env-test-'));
  try {
    const file = path.join(dir, 'server.env');
    fs.writeFileSync(
      file,
      ['# comment', '', '#SWEEPER_SERVER_PORT=9999', 'SWEEPER_SERVER_BACKUP_DIR=/srv/bulk/sweeper-backups', 'SWEEPER_SERVER_BACKUP_KEEP_DAYS="30"', 'SWEEPER_SERVER_ALLOWED_LOGINS=a@example.test', 'not a setting'].join('\n')
    );
    const env: NodeJS.ProcessEnv = { SWEEPER_SERVER_ALLOWED_LOGINS: 'already@example.test' };
    assert.equal(applyEnvFile(env, file), 2);
    const config = parseServerConfig(env);
    assert.equal(config.backupDir, path.normalize('/srv/bulk/sweeper-backups'));
    assert.equal(config.backupKeepDays, 30);
    assert.equal(config.port, 8770, 'a commented-out line stays a default');
    assert.deepEqual(config.allowedLogins, ['already@example.test'], 'the real environment wins');
    assert.equal(applyEnvFile({}, path.join(dir, 'missing.env')), 0, 'a missing file is fine');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
