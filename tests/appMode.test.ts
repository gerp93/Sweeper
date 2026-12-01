// The desktop app's Local / Server mode rules (src/main/appMode.ts): which address is accepted, who is asked, and
// what the "server is not reachable" page does. No Electron, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ServerUrlError,
  chooserPage,
  decideStartup,
  parseHealth,
  serverWindowTitle,
  staysInWindow,
  unreachablePage,
  validateServerUrl,
} from '../src/main/appMode';

test('a server address must be https, or http for this same computer, with nothing after the host and port', () => {
  assert.equal(validateServerUrl('https://holocron.example.ts.net:8770'), 'https://holocron.example.ts.net:8770');
  assert.equal(validateServerUrl('  holocron.example.ts.net:8770/ '), 'https://holocron.example.ts.net:8770');
  assert.equal(validateServerUrl('https://HOLOCRON.example.ts.net:8770/'), 'https://holocron.example.ts.net:8770');
  assert.equal(validateServerUrl('http://127.0.0.1:8770'), 'http://127.0.0.1:8770');
  assert.equal(validateServerUrl('http://localhost:8770'), 'http://localhost:8770');
  for (const bad of [
    '',
    '   ',
    'http://holocron.example.ts.net:8770', // plain http to another computer
    'http://192.168.1.5:8770',
    'ftp://holocron.example.ts.net',
    'https://user:pass@holocron.example.ts.net:8770', // never keep a password in the address
    'https://holocron.example.ts.net:8770/app',
    'https://holocron.example.ts.net:8770/?x=1',
    'https://holocron.example.ts.net:8770/#top',
    'https://',
  ]) {
    assert.throws(() => validateServerUrl(bad), ServerUrlError, JSON.stringify(bad));
  }
});

test('existing installations stay Local without being asked; only a brand-new one is asked, once', () => {
  // Never chose, but already has data (the whole existing user base): Local, nothing asked, nothing written.
  assert.deepEqual(decideStartup({}, true), { kind: 'local' });
  assert.deepEqual(decideStartup({ dbPath: 'D:\\Sync\\sweeper.db' }, false), { kind: 'local' });
  // A brand-new installation is asked.
  assert.deepEqual(decideStartup({}, false), { kind: 'ask' });
  // After choosing, it is not asked again.
  assert.deepEqual(decideStartup({ mode: 'local' }, false), { kind: 'local' });
  assert.deepEqual(decideStartup({ mode: 'server', serverUrl: 'https://holocron.example.ts.net:8770' }, false), {
    kind: 'server',
    serverUrl: 'https://holocron.example.ts.net:8770',
  });
  // Server mode with local data present is still server mode (the choice was made on purpose).
  assert.equal(decideStartup({ mode: 'server', serverUrl: 'https://holocron.example.ts.net:8770' }, true).kind, 'server');
});

test('a damaged setting never locks anyone out of their own data', () => {
  assert.deepEqual(decideStartup({ mode: 'server', serverUrl: 'not an address' }, true), { kind: 'local' });
  assert.deepEqual(decideStartup({ mode: 'server' }, true), { kind: 'local' });
  assert.deepEqual(decideStartup({ mode: 'server', serverUrl: 'http://evil.example.test' }, true), { kind: 'local' });
  assert.deepEqual(decideStartup({ mode: 'banana' }, true), { kind: 'local' });
  assert.deepEqual(decideStartup({ mode: 'server', serverUrl: 42 }, false), { kind: 'ask' });
});

test('the window onto a server stays on the server and sends everything else to the browser', () => {
  const server = 'https://holocron.example.ts.net:8770';
  assert.equal(staysInWindow('https://holocron.example.ts.net:8770/#/settings', server), true);
  assert.equal(staysInWindow('https://holocron.example.ts.net:8770/assets/app.js', server), true);
  assert.equal(staysInWindow('https://holocron.example.ts.net:8765/', server), false); // another port is another server
  assert.equal(staysInWindow('https://evil.example.test/', server), false);
  assert.equal(staysInWindow('http://holocron.example.ts.net:8770/', server), false);
  assert.equal(staysInWindow('not a url', server), false);
});

test('the unreachable page says so, offers a retry, retries by itself and never shows a local copy', () => {
  const html = unreachablePage('https://holocron.example.ts.net:8770', 'ERR_CONNECTION_REFUSED');
  assert.match(html, /Can't reach the Sweeper server/);
  assert.match(html, /ERR_CONNECTION_REFUSED/);
  assert.match(html, /Try again/);
  assert.match(html, /15000/); // a retry every 15 seconds on its own
  assert.match(html, /shows nothing of its own/);
  assert.match(html, /Help, Connection/); // the way back to Local
  assert.match(html, /default-src 'none'/);
});

test('text from the network or the settings cannot inject markup into the pages', () => {
  const evil = '<img src=x onerror=alert(1)>"\'&';
  const html = unreachablePage('https://holocron.example.ts.net:8770', evil);
  assert.equal(html.includes('<img src=x'), false);
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;'));
  const script = unreachablePage('https://x.example.test:8770/</script><script>alert(1)</script>', 'x');
  assert.equal(script.includes('</script><script>alert(1)'), false);
  const chooser = chooserPage({ mode: 'server', serverUrl: '</script><script>alert(1)</script>', hasLocalData: true, firstRun: false });
  assert.equal(chooser.includes('</script><script>alert(1)'), false);
});

test('the chooser page offers both choices, says nothing is moved, and starts on the current one', () => {
  const first = chooserPage({ mode: 'local', serverUrl: '', hasLocalData: false, firstRun: true });
  assert.match(first, /On this computer/);
  assert.match(first, /On a Sweeper server/);
  assert.match(first, /No server needed/);
  assert.match(first, /Choose once/);
  const later = chooserPage({ mode: 'server', serverUrl: 'https://holocron.example.ts.net:8770', hasLocalData: true, firstRun: false });
  assert.match(later, /Nothing is moved or copied/);
  assert.match(later, /stays exactly where it is/);
  assert.ok(later.includes('"mode":"server"'));
});

test('only a real Sweeper server answer is accepted by the connection test', () => {
  assert.equal(parseHealth({ status: 'ok', server_version: '1.2.3' }), '1.2.3');
  assert.equal(parseHealth({ status: 'ok' }), null);
  assert.equal(parseHealth({ status: 'fine', server_version: '1.2.3' }), null);
  assert.equal(parseHealth(null), null);
  assert.equal(parseHealth('ok'), null);
  assert.equal(serverWindowTitle('https://holocron.example.ts.net:8770'), 'Sweeper (server: holocron.example.ts.net:8770)');
});
