// Starts the built server as a real program (the bundle with node, or the installed `sweeper-server` command) in a
// temporary data folder and checks that it answers: health, sign-in, the app API, a save, a backup. It is how CI
// proves the .deb's single-executable program works (it hands sql.js its WebAssembly differently from the bundle).
//
//   node scripts/smoke-test.js                       # dist/server/sweeper-server.cjs with the current node
//   node scripts/smoke-test.js --command sweeper-server   # an installed program
//
// Every value here is made up. Nothing is printed except pass or fail.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const args = process.argv.slice(2);
const cmdIndex = args.indexOf('--command');
const command = cmdIndex >= 0 ? [args[cmdIndex + 1]] : [process.execPath, path.join(__dirname, '..', 'dist', 'server', 'sweeper-server.cjs')];
const webDir = path.join(__dirname, '..', 'dist', 'renderer');
const PASSWORD = 'smoke test password 123';
const PORT = 18000 + Math.floor(Math.random() * 1000);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweeper-smoke-'));
const env = {
  ...process.env,
  SWEEPER_SERVER_DATA_DIR: path.join(dir, 'data'),
  SWEEPER_SERVER_WEB_DIR: fs.existsSync(path.join(webDir, 'index.html')) ? webDir : dir,
  SWEEPER_SERVER_PORT: String(PORT),
  SWEEPER_SERVER_BACKUP_DIR: path.join(dir, 'backups'),
  SWEEPER_SERVER_SIMPLEFIN_ACCESS_URL_FILE: path.join(dir, 'none'),
};
fs.mkdirSync(path.join(dir, 'backups'));

function fail(message) {
  console.error('SMOKE TEST FAILED: ' + message);
  cleanup(1);
}
let child = null;
function cleanup(code) {
  if (child) child.kill('SIGTERM');
  setTimeout(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
    process.exit(code);
  }, 500);
}

function run(argv, input) {
  return spawnSync(command[0], [...command.slice(1), ...argv], { env, input, encoding: 'utf8' });
}

function call(method, url, body, cookie) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers = {};
    if (payload !== undefined) headers['Content-Type'] = 'application/json';
    if (method === 'POST') {
      headers['X-Sweeper'] = '1';
      headers.Origin = `http://127.0.0.1:${PORT}`;
    }
    if (cookie) headers.Cookie = cookie;
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: url, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data }));
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

async function main() {
  if (cmdIndex < 0) {
    const bundle = fs.readFileSync(command[1], 'utf8');
    if (/require\(["']electron["']\)/.test(bundle)) return fail('the server bundle imports Electron');
  }
  const version = run(['--version']);
  if (version.status !== 0 || !/^sweeper-server \S+/.test(version.stdout)) return fail('--version did not print a version');

  const pw = run(['set-password'], PASSWORD + '\n');
  if (pw.status !== 0) return fail('set-password failed: ' + pw.stderr);

  child = spawn(command[0], [...command.slice(1), 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let started = false;
  child.stdout.on('data', (d) => {
    if (String(d).includes('listening on')) started = true;
  });
  child.stderr.on('data', () => {});
  child.on('exit', (code) => {
    if (!started) fail('the server exited before it was listening (code ' + code + ')');
  });
  for (let i = 0; i < 100 && !started; i++) await new Promise((r) => setTimeout(r, 100));
  if (!started) return fail('the server did not start in 10 seconds');

  const health = await call('GET', '/healthz');
  if (health.status !== 200 || !JSON.parse(health.data).server_version) return fail('/healthz did not answer');
  if (JSON.parse(health.data).server_version !== version.stdout.trim().split(' ')[1]) return fail('/healthz and --version disagree');

  const denied = await call('POST', '/api/rpc/accounts%3AgetAll', []);
  if (denied.status !== 401) return fail('the API answered without signing in');

  const login = await call('POST', '/api/login', { password: PASSWORD });
  if (login.status !== 200) return fail('sign-in failed (' + login.status + ')');
  const cookie = String(login.headers['set-cookie'][0]).split(';')[0];

  const created = await call('POST', '/api/rpc/accounts%3Acreate', [{ friendlyName: 'Smoke Payee' }], cookie);
  if (created.status !== 200) return fail('creating an account failed');
  const list = JSON.parse((await call('POST', '/api/rpc/accounts%3AgetAll', [], cookie)).data);
  if (!list.ok || list.result.length !== 1) return fail('the account was not saved');
  const rules = JSON.parse((await call('POST', '/api/rpc/importRules%3AgetAll', [], cookie)).data);
  if (!rules.ok || rules.result.length < 1) return fail('the default import rules were not seeded');

  const backup = run(['backup']);
  if (backup.status !== 0) return fail('backup failed: ' + backup.stderr + backup.stdout);
  if (!fs.readdirSync(path.join(dir, 'backups')).some((f) => /^sweeper-.*\.db$/.test(f))) return fail('backup wrote no file');

  const check = run(['check']);
  if (check.status !== 0 || !/Web password:\s+set/.test(check.stdout)) return fail('check did not report the password');

  console.log('Smoke test passed.');
  cleanup(0);
}

main().catch((err) => fail(String(err && err.message ? err.message : err)));
