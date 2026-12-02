// The desktop app's two modes. No Electron in this file, so the rules are tested on their own.
//
//   Local   (the default, and the only mode that needs nothing): the data is on this computer, the SimpleFIN
//           connection is encrypted with the OS secret store, no server. Exactly how the app always worked.
//   Server: the window is only a window onto a Sweeper server (see the README): it opens the server's own page and
//           signs in there with the server's password. It holds no data and runs no import; if the server cannot be
//           reached it says so and tries again; it never falls back to a local copy.
//
// Nothing is moved or copied when switching: the data on this computer stays where it is and is there again on
// switching back. An existing installation stays Local, silently, and is never asked.

export type AppMode = 'local' | 'server';

export interface ModeConfig {
  mode?: unknown;
  serverUrl?: unknown;
  dbPath?: unknown;
}

export type StartupDecision =
  | { kind: 'local' }
  | { kind: 'server'; serverUrl: string }
  /** A brand-new installation that has never chosen: show the one-time choice. */
  | { kind: 'ask' };

export class ServerUrlError extends Error {}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * The address of a Sweeper server as the app will keep and open it: https (a Tailscale address, for example
 * https://holocron.<tailnet>.ts.net:8770), or http only for a server on this same computer. No sign-in details,
 * path, query or fragment: just the address. Throws a message to show the person.
 */
export function validateServerUrl(input: string): string {
  const text = String(input ?? '').trim();
  if (!text) throw new ServerUrlError('Enter the address of the Sweeper server.');
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new ServerUrlError("That doesn't look like an address. It should be like https://holocron.example.ts.net:8770");
  }
  if (url.username || url.password) throw new ServerUrlError('Leave any user name or password out of the address: you sign in on the server page.');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
    throw new ServerUrlError('The address must start with https:// (http:// is only accepted for a server on this same computer).');
  }
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    throw new ServerUrlError('Give just the address of the server (host and port), with nothing after it.');
  }
  return url.origin;
}

/** Whether to open the app as Local, as a window onto a server, or to ask. Reads only what it is given. */
export function decideStartup(config: ModeConfig, localDatabaseExists: boolean): StartupDecision {
  if (config.mode === 'server' && typeof config.serverUrl === 'string') {
    try {
      return { kind: 'server', serverUrl: validateServerUrl(config.serverUrl) };
    } catch {
      // A damaged setting never locks anyone out of their own data: fall through to the safe answers below.
    }
  }
  if (config.mode === 'local') return { kind: 'local' };
  // No choice recorded. An installation that already has data (or a chosen database location) is an existing
  // user: Local, no question, nothing written. Only a brand-new installation is asked, once.
  const hasData = localDatabaseExists || (typeof config.dbPath === 'string' && config.dbPath.trim() !== '');
  return hasData ? { kind: 'local' } : { kind: 'ask' };
}

/** Whether the window may navigate to `url` by itself: only pages of the server, over its own address. */
export function staysInWindow(url: string, serverUrl: string): boolean {
  try {
    return new URL(url).origin === new URL(serverUrl).origin;
  } catch {
    return false;
  }
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const PAGE_STYLE =
  'margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#081d46;color:#fff;font-family:system-ui,-apple-system,Segoe UI,sans-serif;';

/**
 * What the window shows when the server does not answer: what went wrong, a button, and a retry on its own every
 * 15 seconds. It never falls back to a local copy of the data.
 */
export function unreachablePage(serverUrl: string, reason: string): string {
  const target = JSON.stringify(serverUrl).replace(/</g, '\\u003c');
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">` +
    '<title>Sweeper (server)</title></head>' +
    `<body style="${PAGE_STYLE}">` +
    '<div style="max-width:560px;padding:24px;">' +
    "<p style=\"font-size:20px;margin:0 0 12px;\">Can't reach the Sweeper server</p>" +
    `<p style="margin:0 0 8px;opacity:.9">${escapeHtml(serverUrl)}</p>` +
    `<p style="margin:0 0 20px;opacity:.8">${escapeHtml(reason)}</p>` +
    '<p style="margin:0 0 20px;opacity:.8">This app is set to use the server, so it shows nothing of its own. Check that the server is on and that Tailscale is connected on this computer. Trying again every 15 seconds. To use Sweeper on this computer instead, choose Help, Connection.</p>' +
    '<button id="retry" style="font:inherit;padding:8px 18px;border-radius:6px;border:0;cursor:pointer;">Try again</button>' +
    `</div><script>var target=${target};document.getElementById('retry').onclick=function(){location.href=target};` +
    `setTimeout(function(){location.href=target},15000);</script></body></html>`
  );
}

export interface ChooserState {
  mode: AppMode;
  serverUrl: string;
  /** True when there is data on this computer (so the Local choice can say it is kept). */
  hasLocalData: boolean;
  /** True on the very first run, before any choice has been made. */
  firstRun: boolean;
}

/** The small window where the mode is chosen (first run, Settings or Help, Connection). It talks to main through the chooser preload. */
export function chooserPage(state: ChooserState): string {
  const data = JSON.stringify(state).replace(/</g, '\\u003c');
  const local = state.hasLocalData
    ? 'The data on this computer stays exactly where it is.'
    : 'Everything is kept on this computer.';
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">` +
    '<title>Sweeper: where is your data?</title></head>' +
    `<body style="${PAGE_STYLE}align-items:flex-start;">` +
    '<div style="max-width:520px;padding:28px;">' +
    '<h1 style="font-size:20px;margin:0 0 6px;">Where should Sweeper keep your data?</h1>' +
    `<p style="margin:0 0 18px;opacity:.85;font-size:14px;">${state.firstRun ? 'Choose once; you can change it later under Help, Connection.' : 'Nothing is moved or copied when you switch; the data in the other place stays as it is.'}</p>` +
    '<label style="display:block;padding:12px;border:1px solid rgba(255,255,255,.35);border-radius:8px;margin-bottom:10px;cursor:pointer;">' +
    '<input type="radio" name="mode" value="local" id="m-local"> <b>On this computer</b>' +
    `<div style="opacity:.8;font-size:13px;margin:4px 0 0 22px;">${escapeHtml(local)} No server needed. This is how Sweeper has always worked.</div></label>` +
    '<label style="display:block;padding:12px;border:1px solid rgba(255,255,255,.35);border-radius:8px;margin-bottom:10px;cursor:pointer;">' +
    '<input type="radio" name="mode" value="server" id="m-server"> <b>On a Sweeper server</b>' +
    '<div style="opacity:.8;font-size:13px;margin:4px 0 8px 22px;">This window only shows the server\'s own page (you sign in there). The data and the bank import live on the server.</div>' +
    '<input id="url" type="text" spellcheck="false" placeholder="https://holocron.example.ts.net:8770" style="width:calc(100% - 22px);margin-left:22px;font:inherit;padding:6px;border-radius:4px;border:0;box-sizing:border-box;">' +
    '</label>' +
    '<div id="msg" style="min-height:20px;font-size:13px;margin:6px 0 10px;"></div>' +
    '<button id="save" style="font:inherit;padding:8px 18px;border-radius:6px;border:0;cursor:pointer;">Save</button> ' +
    '<button id="cancel" style="font:inherit;padding:8px 18px;border-radius:6px;border:1px solid rgba(255,255,255,.5);background:none;color:#fff;cursor:pointer;">' +
    (state.firstRun ? 'Use it on this computer' : 'Cancel') +
    '</button></div>' +
    `<script>var state=${data};var $=function(i){return document.getElementById(i)};` +
    '$("m-"+state.mode).checked=true;$("url").value=state.serverUrl||"";' +
    'function msg(t,bad){var m=$("msg");m.textContent=t;m.style.color=bad?"#ffb4b4":"#b9f6ca"}' +
    '$("url").addEventListener("focus",function(){$("m-server").checked=true});' +
    '$("cancel").onclick=function(){window.sweeperMode.choose("local","").then(function(r){if(r&&r.error)msg(r.error,true)})};' +
    '$("save").onclick=function(){var mode=$("m-server").checked?"server":"local";$("save").disabled=true;' +
    'msg(mode==="server"?"Checking the server…":"Saving…");' +
    'var p=mode==="server"?window.sweeperMode.test($("url").value).then(function(t){if(t.error){throw new Error(t.error)}return window.sweeperMode.choose("server",$("url").value)}):window.sweeperMode.choose("local","");' +
    'p.then(function(r){if(r&&r.error)throw new Error(r.error)}).catch(function(e){$("save").disabled=false;msg(e.message,true)})};' +
    '</script></body></html>'
  );
}

/** What a server's /healthz must look like for the address to be accepted as a Sweeper server. */
export function parseHealth(body: unknown): string | null {
  const b = body as { status?: unknown; server_version?: unknown } | null;
  return b && b.status === 'ok' && typeof b.server_version === 'string' && b.server_version.length < 64 ? b.server_version : null;
}

/** The title of the window onto a server, which says what it is and where it points. */
export function serverWindowTitle(serverUrl: string): string {
  try {
    return `Sweeper (server: ${new URL(serverUrl).host})`;
  } catch {
    return 'Sweeper (server)';
  }
}
