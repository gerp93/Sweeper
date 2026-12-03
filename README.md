![Sweeper logo](assets/logo.png)

# Sweeper

Bare-bones spend tracker for an AIO/HELOC checking companion account. Import a checking-account CSV statement, filter out the sweep/transfer plumbing (`LNS ADV FRM`, `LNS PAY TO`, etc.) via editable rules, and track the true HELOC spendable balance forward from a manually set starting balance anchor.

This repo follows the shared conventions in [gerp93/KVG_Standards](https://github.com/gerp93/KVG_Standards) (theming, release/CI, update-check, licensing, DB location) — see that repo for the rules this one is expected to keep up with.

## Automated import (SimpleFIN Bridge)

Instead of exporting a CSV, Sweeper can pull transactions straight from the bank through
[SimpleFIN Bridge](https://www.simplefin.org/) (a paid service that connects to the bank).

1. In SimpleFIN Bridge, connect the bank and create a new app connection. Copy its **setup token**.
2. In Sweeper, open **Import > Automated Import**, paste the token and press **Connect**.
   A setup token works once; if it was already used, make a new one.
3. If the bank has more than one account, tick the ones to import.

From then on Sweeper imports new posted transactions every time it opens (at most once an hour,
because SimpleFIN allows about 24 refreshes a day) and again every 24 hours while it stays open
(counted from the last successful import; SimpleFIN doesn't publish a time of day for its own
refresh, only "daily updates"). A failed scheduled sync retries after an hour. There is no
background service: when Sweeper is closed nothing runs, and the next launch catches up.
**Sync now** imports on demand. Imports
use the same import rules and account names as the CSV import, and a transaction is never
imported twice: each is remembered by its SimpleFIN id, and the first sync skips rows that were
already imported by hand (same amount, same day or a day either side). Pending transactions wait
until they post. A failed sync shows a notice at the top of the window and never blocks startup.
The CSV import stays available.

### Automatic reconciliation

Under **Reconcile against**, pick the account whose balance Sweeper should check (for example the
HELOC). After each import Sweeper reads that account's *available balance* (or its balance, when
SimpleFIN omits the available one) and compares it with Sweeper's computed balance as of the day the
bank stamped it. If they match to the cent, a reconciliation is recorded, the same as confirming on
the Reconcile page by hand. If they don't match, nothing is recorded (a reconciliation marks
earlier transactions as checked); the difference shows in Settings and in the notice at the top of
the window. No transactions are imported from the reconcile account unless it is also ticked under
**Import from**.

The access SimpleFIN gives Sweeper is a credential. It is kept in `simplefin.json` in Sweeper's
app-data folder (not in the database, which may live in a synced folder), encrypted with the
operating system's secret store, and is only sent to SimpleFIN. Sweeper refuses to save it on a
computer with no secret store. **Disconnect** removes it; to cut off access completely, also delete
the app connection at SimpleFIN Bridge.

## Sweeper server (one copy on a home server, the desktop app as a window onto it)

Sweeper can also run headless on an always-on Debian or Ubuntu machine (the author's is a house server called the Holocron): **one
instance holds all the data**, serves Sweeper's pages to a browser, a phone or the desktop app, and runs the SimpleFIN import on its
own timer, so it no longer depends on a PC being on. **Nobody has to run a server**: the desktop app still works on its own, with its
data on that computer, exactly as before (see "Local or server" below).

It is built from the same code as the desktop app: the one list of what Sweeper can do (`src/main/core/handlers.ts`) is answered
over Electron IPC by the desktop app and over HTTP by the server, and the page is the same page in both (`src/renderer/webApi.ts`
turns `window.electronAPI.<domain>.<method>()` into `POST /api/rpc/<domain>:<method>`). The data file is the same SQLite file the
desktop app uses, so a database can move either way.

**Install** (amd64 Debian or Ubuntu; no Node needed, the program carries its own): download `sweeper-server_<version>_amd64.deb` from the
[Releases page](../../releases) and `sudo apt install ./sweeper-server_<version>_amd64.deb`. The package creates the unprivileged user
`sweeper-server` and `/var/lib/sweeper-server`, installs `sweeper-server.service` and **enables it without starting it**. Then:

1. Set the web password (typed twice, hidden; at least 12 characters): `sudo -u sweeper-server sweeper-server set-password`
2. Start it: `sudo systemctl start sweeper-server`
3. Share it with your tailnet only, on its own port: `sudo tailscale serve --bg --https=8770 http://127.0.0.1:8770`
   (**never** `tailscale funnel`, and never `tailscale serve --bg 8770`, which claims the root of port 443). Open
   `https://<box>.<tailnet>.ts.net:8770` and sign in.
4. `sudo -u sweeper-server sweeper-server check` shows what is set up (no secrets or data).

**Automatic deploys to the Holocron.** `.github/workflows/deploy-holocron.yml` installs each new release on the author's house server through its self-hosted
GitHub runner (the reusable `deploy-holocron.yml` of `kvgenius/KVG_Standards`, type `deb`). It runs after a successful push-triggered **Auto Release** on `main` (a `workflow_run`,
because the `.deb` exists only once the release has finished; a `release:` or tag trigger would be refused by the deploy's guard), restarts `sweeper-server.service` and requires
`http://127.0.0.1:8770/healthz` to report the installed version. Releases made by hand (Cut Release) do not deploy; install those with `apt install` as above. It only works with a runner on that box.

**Security.** This is bank data, so nothing is reachable without the password except the static page itself (no data), its home-screen
icons and `/healthz` (up, and the version). The server listens on `127.0.0.1` only and refuses to start on any other address unless
`SWEEPER_SERVER_ALLOW_NON_LOOPBACK=1` is set on purpose. The password is stored only as a salted scrypt hash in
`/var/lib/sweeper-server/auth.json` (mode 0600). Sign-in sets an `HttpOnly; Secure; SameSite=Strict` cookie that ends after 7 days
idle; five wrong passwords lock the sign-in out for 15 minutes; every request that changes anything needs a same-origin header
(CSRF); an optional `SWEEPER_SERVER_ALLOWED_LOGINS` list restricts the page to named Tailscale logins. Nothing logs passwords,
sessions, request bodies or transactions. The unit runs as the unprivileged user with `ProtectSystem=strict`, may write only
`/var/lib/sweeper-server`, and is capped at 256 MB. Passkey sign-in is not built yet (see `TODO.md`).

**The SimpleFIN credential on a server.** A box has no operating-system secret store, so the server never keeps the access URL itself
and the page never asks for a setup token. It is provided from outside, by the box's secrets vault, and the server only reads it, again
before every import (so a rotated value needs no restart). In order: the file `SWEEPER_SERVER_SIMPLEFIN_ACCESS_URL_FILE` (default
`/run/sweeper-server/simplefin-access-url`, one line, written by the vault's agent), a systemd credential named
`simplefin-access-url`, or the variable `SWEEPER_SERVER_SIMPLEFIN_ACCESS_URL`. To turn a SimpleFIN setup token into the access URL,
in a terminal on the box: `sudo -u sweeper-server sweeper-server claim-token` (token typed hidden; it prints the access URL to the
terminal only, for the owner to put in the vault; `--write <file>` saves it with mode 0600 and prints nothing). In Settings the
connection shows as managed by the server, with no token field and no Disconnect. Everything else about the import (accounts,
reconciliation, the 24-hour schedule counted from the last good import, one sync at most an hour apart at start) is the desktop app's
code, unchanged.

**Backups.** `sweeper-server backup` writes one consistent, checked copy of the database to `SWEEPER_SERVER_BACKUP_DIR` (it opens the
database, runs SQLite's integrity check, writes a fresh serialization to a hidden temporary name, checks that too, then renames it into
place), keeps the last `SWEEPER_SERVER_BACKUP_KEEP_DAYS` days (14) and deletes only files it made. It never creates the folder, and with
`SWEEPER_SERVER_BACKUP_REQUIRE_MOUNT` set it refuses unless that is a separate mounted drive, so a missing external drive can never fill
the internal disk. The server saves its own database by renaming a complete file into place, so a copy is never taken from a file that is
being written. `sweeper-server-backup.timer` (03:20 nightly) is shipped but **not** enabled: it needs the folder first (see
`/etc/sweeper-server/server.env`). A backup contains all the data: treat it like the database.

**Moving an existing database to the server** (for example the desktop app's `sweeper.db`): stop the service, then as the service user
`sudo -u sweeper-server sweeper-server import-db /path/to/sweeper.db` (it checks the file, refuses to replace a database that has data
unless `--replace`, and keeps the old one as `sweeper.db.before-import`), then start the service. Move the file over a channel you
trust; it is financial data.

**Upgrades:** `sudo apt install ./sweeper-server_<newer>.deb` restarts a running service and keeps the data and `server.env`. Removing
the package keeps the data; `purge` deletes the database, the sign-in file and the settings, never the backups.

### Local or server (the desktop app)

The desktop app has two modes and **Local is the default and the only one that needs nothing**: data on this computer, the SimpleFIN
connection encrypted with the operating system's secret store, no server. People who install only the desktop app never see the other
mode unless they ask for it. In **Server** mode the app is only a window onto a Sweeper server: it opens the server's own page (sign in
with the server's password), says so, and if the server cannot be reached shows a page saying so and tries again every 15 seconds; it
never shows a local copy. Choose or change the mode under Settings, App Setup, Connection, or Help, Connection; an existing installation stays in
Local mode, with its data untouched, and nothing is moved or copied when switching.

## Development

```
npm install
npm run dev
```

## Tests

```
npm test
```

Runs the unit tests in `tests/` (SimpleFIN mapping and dedupe, the shared handlers, the headless server's sign-in, API, credential and backup, and the web identity; made-up data only). `npm run typecheck` checks all three builds, and after `npm run build:renderer && npm run build:server`, `node scripts/smoke-test.js` starts the built server as a real program and uses it.

## Build

```
npm run build
npm run package
```

## Releases

Every push to `main` triggers [Auto Release](.github/workflows/auto-release.yml), which bumps a semantic version tag and calls [KVG_Standards' `release-electron.yml`](https://github.com/gerp93/KVG_Standards/blob/main/.github/workflows/release-electron.yml) to package Sweeper for Windows, macOS, and Linux via `electron-builder` and publish the installers to a new [GitHub Release](../../releases). [Cut Release](.github/workflows/cut-release.yml) is also available for a manually chosen version instead of the auto-bump. Since `auto-release.yml` bumps on every push regardless of content, a release with no real code change (e.g. picking up an updated KVG_Standards workflow) should go through a dated entry in [`VERSION_BUMP.md`](VERSION_BUMP.md) instead of an empty commit.

To download a build, go to the [Releases page](../../releases) and grab the installer for your platform from the latest release's assets:

- `*.exe` — Windows installer
- `*.dmg` — macOS disk image (initial install)
- `*.AppImage` — Linux AppImage
- `sweeper-server_<version>_amd64.deb` — the headless server for Debian/Ubuntu (see above)

These builds are unsigned (no code-signing certificate is configured), so Windows SmartScreen and macOS Gatekeeper will warn about an unrecognized publisher — you'll need to click through ("More info" → "Run anyway" on Windows, or right-click → "Open" on macOS) to launch it.

### Auto-updates

Once installed, the packaged app checks this repo's Releases on launch and silently downloads any newer version via `electron-updater`. When a download finishes, you'll get a prompt to restart and install now, or it installs automatically the next time you quit. You only need to manually download from Releases for the very first install (or if you skip enough updates that a manual re-download is easier).
