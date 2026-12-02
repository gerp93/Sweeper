// "Web mode": the page is not running inside the desktop app's own window with its Electron preload, but opened
// from a Sweeper server (in a browser, on a phone, or in the desktop app's window onto the server). Everything it
// asks of the app then goes over HTTP (src/renderer/webApi.ts) and the desktop-only parts of Settings (database
// location, the app updater) are hidden, because the data and the version belong to the server.
let web = false;

export function markWebMode(): void {
  web = true;
}

export function isWebMode(): boolean {
  return web;
}
