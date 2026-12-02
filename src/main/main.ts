import { app, BrowserWindow, ipcMain, dialog, Menu, MenuItem, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import * as path from 'path';
import * as fs from 'fs';
import initSqlJs from 'sql.js';
import { initDatabase, saveDatabase, setDefaultDbPathResolver, setSqlLoader } from './database/schema';
import {
  pinUserDataPath,
  readConfig,
  writeConfig,
  getConfiguredDbPath,
  getEffectiveDbPath,
  getDefaultDbPath,
  isUsingDefaultLocation,
  setDbPath,
  resetToDefaultDbPath,
  getDbFileSizeBytes,
} from './dbLocation';
import { Database } from 'sql.js';
import { SimplefinStore } from './simplefin/store';
import { osKeeper } from './simplefin/osKeeper';
import { createServices } from './core/services';
import { createHandlers, Services } from './core/handlers';
import {
  AppMode,
  ServerUrlError,
  StartupDecision,
  chooserPage,
  decideStartup,
  parseHealth,
  serverWindowTitle,
  staysInWindow,
  unreachablePage,
  validateServerUrl,
} from './appMode';


pinUserDataPath();
setDefaultDbPathResolver(getEffectiveDbPath);
setSqlLoader(() => initSqlJs());
app.setName('sweeper');

const REPO_URL = 'https://github.com/gerp93/Sweeper';
const ISSUES_URL = `${REPO_URL}/issues`;

// Guards against a real race: if a second launch attempt's 'second-instance'
// event lands while this process is still awaiting initDatabase() (loading
// the sql.js WASM engine takes a moment), the handler below would see
// mainWindow as still null and create a *second* window ahead of the real
// startup flow -- one whose renderer calls the API before
// registerIPCHandlers() has run, permanently stuck showing "No handler
// registered" / default values, even though the database itself is
// completely fine. Only act on second-instance once startup has finished.
let appInitialized = false;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  // app.quit() has been observed leaving this process alive for hours
  // instead of exiting (the loser of the lock never reaches 'ready', so
  // there's no window/before-quit lifecycle to fall back on) -- force it.
  setTimeout(() => process.exit(0), 1000);
} else {
  app.on('second-instance', () => {
    if (!appInitialized) return;
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });
}

let mainWindow: BrowserWindow | null = null;
let chooserWindow: BrowserWindow | null = null;
// How this run opened: Local (the default), a window onto a Sweeper server, or the one-time first-run choice.
// See appMode.ts. Local is exactly how the app always worked.
let startup: StartupDecision = { kind: 'local' };
let db: Database | null = null;
let services: Services;

// Replaces Electron's default File/Edit/Window/Help menu bar with a minimal
// View + Help (plus the macOS app-name menu), per KVG_Standards'
// electron-menu.md. Dev-only items stay gated behind !app.isPackaged, and
// dropping the Edit menu is offset by attachContextMenu's right-click
// cut/copy/paste/select-all below.
function setupApplicationMenu(): void {
  const isMac = process.platform === 'darwin';

  const viewMenu: Electron.MenuItemConstructorOptions = {
    label: 'View',
    submenu: [
      ...(!app.isPackaged
        ? [
            { role: 'reload' as const },
            { role: 'forceReload' as const },
            { role: 'toggleDevTools' as const },
            { type: 'separator' as const },
          ]
        : []),
      { role: 'resetZoom' as const },
      { role: 'zoomIn' as const },
      { role: 'zoomOut' as const },
      { type: 'separator' as const },
      { role: 'togglefullscreen' as const },
    ],
  };

  const helpMenu: Electron.MenuItemConstructorOptions = {
    label: 'Help',
    role: 'help',
    submenu: [
      {
        label: 'GitHub Repository',
        click: () => shell.openExternal(REPO_URL),
      },
      {
        label: 'Report an Issue',
        click: () => shell.openExternal(ISSUES_URL),
      },
      { type: 'separator' as const },
      {
        label: startup.kind === 'server' ? `Connection (server: ${new URL(startup.serverUrl).host})…` : 'Connection (this computer)…',
        click: () => showChooser(false),
      },
      { type: 'separator' as const },
      {
        label: `Version ${app.getVersion()}`,
        enabled: false,
      },
    ],
  };

  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    viewMenu,
    helpMenu,
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Right-click cut/copy/paste/select-all, since setupApplicationMenu() above
// drops the stock Edit menu that would otherwise provide those actions/
// accelerators.
function attachContextMenu(win: BrowserWindow): void {
  win.webContents.on('context-menu', (_event, params) => {
    const menu = new Menu();

    if (params.isEditable) {
      if (params.editFlags.canCut) {
        menu.append(new MenuItem({ role: 'cut' }));
      }
      if (params.editFlags.canCopy) {
        menu.append(new MenuItem({ role: 'copy' }));
      }
      if (params.editFlags.canPaste) {
        menu.append(new MenuItem({ role: 'paste' }));
      }
      if (params.editFlags.canSelectAll) {
        menu.append(new MenuItem({ role: 'selectAll' }));
      }
    } else if (params.selectionText) {
      menu.append(new MenuItem({ role: 'copy' }));
    }

    if (menu.items.length === 0) return;
    menu.popup({ window: win });
  });
}

function createWindow() {
  // Server mode and the first-run choice have their own windows; everything below is Local mode, unchanged.
  if (startup.kind === 'server') return createServerWindow(startup.serverUrl);
  if (startup.kind === 'ask') return showChooser(true);
  mainWindow = new BrowserWindow({
    width: 1300,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    icon: path.join(__dirname, '../../../assets/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
    titleBarStyle: 'default',
    backgroundColor: '#f5f5f5',
  });

  attachContextMenu(mainWindow);

  if (!app.isPackaged) {
    mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../../renderer/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Server mode: the window is only a window onto the server's own page (the same page a browser or a phone shows),
// not a second copy of the screens. It is remote content, so it gets no preload (this app's API stays out of its
// reach) and a sandbox. Only pages of the server stay in the window; other links go to the browser.
function createServerWindow(serverUrl: string): void {
  mainWindow = new BrowserWindow({
    width: 1300,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    icon: path.join(__dirname, '../../../assets/icon.png'),
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
    titleBarStyle: 'default',
    backgroundColor: '#081d46',
  });
  const win = mainWindow;
  attachContextMenu(win);

  const openOutside = (url: string): void => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') void shell.openExternal(url);
    } catch {
      // not a web address: ignored
    }
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('data:') || staysInWindow(url, serverUrl)) return;
    event.preventDefault();
    openOutside(url);
  });
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    // -3 is a load that was replaced by another one (a redirect or a retry), not a failure.
    if (!isMainFrame || errorCode === -3 || !validatedUrl.startsWith(serverUrl)) return;
    void win.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(unreachablePage(serverUrl, errorDescription || 'The server did not answer.'))}`
    );
  });
  // Say what this window is, whatever the server's page calls itself.
  win.on('page-title-updated', (event) => {
    event.preventDefault();
    win.setTitle(serverWindowTitle(serverUrl));
  });
  win.setTitle(serverWindowTitle(serverUrl));
  win.on('closed', () => {
    mainWindow = null;
  });
  void win.loadURL(serverUrl).catch(() => undefined); // a failure is shown by the did-fail-load handler
}

// The small "where should Sweeper keep your data?" window: shown once on a brand-new installation, and from
// Help, Connection (or Settings) whenever someone wants to change it. It can only choose; it has no other access.
function showChooser(firstRun: boolean): void {
  if (chooserWindow) {
    chooserWindow.focus();
    return;
  }
  const config = readConfig();
  const state = {
    mode: (startup.kind === 'server' ? 'server' : 'local') as AppMode,
    serverUrl: startup.kind === 'server' ? startup.serverUrl : typeof config.serverUrl === 'string' ? config.serverUrl : '',
    hasLocalData: fs.existsSync(getEffectiveDbPath()),
    firstRun,
  };
  chooserWindow = new BrowserWindow({
    width: 580,
    height: 520,
    resizable: false,
    minimizable: false,
    parent: !firstRun && mainWindow ? mainWindow : undefined,
    modal: !firstRun && !!mainWindow,
    icon: path.join(__dirname, '../../../assets/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'chooserPreload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
    backgroundColor: '#081d46',
    title: 'Sweeper',
  });
  chooserWindow.setMenuBarVisibility(false);
  void chooserWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(chooserPage(state))}`);
  chooserWindow.on('closed', () => {
    chooserWindow = null;
    // Closing the first-run window without choosing quits (nothing was decided); next launch asks again.
    if (firstRun && !mainWindow && process.platform !== 'darwin') app.quit();
  });
}

// "Local or server" IPC. The chooser window is the only one that calls mode:test and mode:choose.
function registerModeHandlers(): void {
  ipcMain.handle('mode:test', async (_event, rawUrl: string) => {
    let serverUrl: string;
    try {
      serverUrl = validateServerUrl(String(rawUrl ?? ''));
    } catch (err) {
      return { error: err instanceof ServerUrlError ? err.message : 'That address cannot be used.' };
    }
    try {
      // Only the server's /healthz, which holds no data: it proves the address is a Sweeper server and is reachable.
      const res = await fetch(`${serverUrl}/healthz`, { signal: AbortSignal.timeout(8000), redirect: 'error' });
      const version = res.ok ? parseHealth(await res.json().catch(() => null)) : null;
      if (!version) return { error: "That address answered, but it doesn't look like a Sweeper server." };
      return { version };
    } catch {
      return { error: "Can't reach that address. Check it, that the server is on, and that Tailscale is connected on this computer." };
    }
  });

  ipcMain.handle('mode:choose', (_event, mode: string, rawUrl: string) => {
    const config = readConfig();
    let serverUrl = '';
    if (mode === 'server') {
      try {
        serverUrl = validateServerUrl(String(rawUrl ?? ''));
      } catch (err) {
        return { error: err instanceof ServerUrlError ? err.message : 'That address cannot be used.' };
      }
      writeConfig({ ...config, mode: 'server', serverUrl });
    } else if (mode === 'local') {
      // Keeps serverUrl so switching back to a server later is one click. The data on this computer is untouched.
      writeConfig({ ...config, mode: 'local' });
    } else {
      return { error: 'Choose either this computer or a server.' };
    }
    const unchanged =
      (mode === 'local' && startup.kind === 'local') ||
      (mode === 'server' && startup.kind === 'server' && startup.serverUrl === serverUrl);
    if (unchanged) {
      chooserWindow?.close();
    } else {
      // The two modes set the app up differently, so switching restarts it. Nothing is moved or copied.
      if (db) saveDatabase(db);
      app.relaunch();
      app.exit();
    }
    return { ok: true };
  });

  // Settings (Local mode only) asks the app to open the same window.
  ipcMain.handle('mode:get', () => ({ mode: startup.kind === 'server' ? 'server' : 'local' }));
  ipcMain.handle('mode:openChooser', () => {
    showChooser(false);
    return { ok: true };
  });
}

function setupAutoUpdater() {
  if (!app.isPackaged) return;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('update-downloaded', (info) => {
    dialog
      .showMessageBox(mainWindow!, {
        type: 'info',
        title: 'Update ready',
        message: `Sweeper ${info.version} has been downloaded.`,
        detail: 'Restart now to install it, or it will install automatically the next time you quit.',
        buttons: ['Restart Now', 'Later'],
        defaultId: 0,
        cancelId: 1,
      })
      .then((result) => {
        if (result.response === 0) {
          autoUpdater.quitAndInstall();
        }
      });
  });

  autoUpdater.on('error', (err) => {
    console.error('Auto-update error:', err);
  });

  autoUpdater.checkForUpdates().catch((err) => {
    console.error('Failed to check for updates:', err);
  });
}

interface UpdateCheckResult {
  status: 'available' | 'not-available' | 'error' | 'unsupported';
  version?: string;
  message?: string;
}

function checkForUpdatesNow(): Promise<UpdateCheckResult> {
  if (!app.isPackaged) {
    return Promise.resolve({ status: 'unsupported' });
  }

  return new Promise((resolve) => {
    const cleanup = () => {
      autoUpdater.removeListener('update-available', onAvailable);
      autoUpdater.removeListener('update-not-available', onNotAvailable);
      autoUpdater.removeListener('error', onError);
    };
    const onAvailable = (info: { version: string }) => {
      cleanup();
      resolve({ status: 'available', version: info.version });
    };
    const onNotAvailable = () => {
      cleanup();
      resolve({ status: 'not-available' });
    };
    const onError = (err: Error) => {
      cleanup();
      const message = err?.message ?? String(err);
      // A CI release job uploads the installer before it generates/uploads the update
      // manifest (it needs the installer's own SHA512 first) -- a check that lands in that
      // multi-minute gap 404s on the manifest even though the release itself is live.
      resolve({
        status: 'error',
        message: message.includes('Cannot find latest')
          ? 'A new version may still be uploading -- try again in a few minutes.'
          : message,
      });
    };

    autoUpdater.once('update-available', onAvailable);
    autoUpdater.once('update-not-available', onNotAvailable);
    autoUpdater.once('error', onError);
    autoUpdater.checkForUpdates().catch(onError);
  });
}

app.whenReady().then(async () => {
  // Belt-and-suspenders: this callback is registered unconditionally above,
  // so make it explicit that the process which lost the single-instance
  // lock must never touch the database, even if 'ready' somehow still
  // fires for it before app.quit()/process.exit() take effect.
  if (!gotLock) return;

  registerModeHandlers();
  startup = decideStartup(readConfig(), fs.existsSync(getEffectiveDbPath()));

  if (startup.kind !== 'local') {
    // Server mode (a window onto the server) and the first-run choice need no database, no services and no
    // SimpleFIN import: nothing on this computer is opened, read or changed.
    setupApplicationMenu();
    createWindow();
    appInitialized = true;
    if (startup.kind === 'server') setupAutoUpdater();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
    return;
  }

  const configuredDbPath = getConfiguredDbPath();
  if (configuredDbPath && !fs.existsSync(configuredDbPath)) {
    const result = await dialog.showMessageBox({
      type: 'error',
      title: 'Database not found',
      message: "Sweeper can't find your configured database file.",
      detail: `Expected it at:\n${configuredDbPath}\n\nThis can happen if a drive is disconnected or a synced folder hasn't loaded yet. Reconnect it and relaunch, or switch back to the default location.`,
      buttons: ['Quit', 'Use Default Location'],
      defaultId: 0,
      cancelId: 0,
    });
    if (result.response === 1) {
      resetToDefaultDbPath();
      app.relaunch();
    }
    app.exit();
    return;
  }

  db = await initDatabase();
  const simplefinStore = new SimplefinStore(path.join(app.getPath('userData'), 'simplefin.json'), osKeeper);
  services = createServices(db, simplefinStore, (result) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send('simplefin:syncFinished', result);
  });

  registerIPCHandlers();

  setupApplicationMenu();
  createWindow();
  appInitialized = true;
  // Automated import: pull new transactions once the window is up, so a slow or failed sync
  // never holds up startup. The result arrives as a 'simplefin:syncFinished' notice.
  mainWindow?.webContents.once('did-finish-load', () => {
    void services.simplefinSyncService.syncOnLaunch();
  });
  services.simplefinSyncService.startSchedule();
  setupAutoUpdater();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (db) {
    saveDatabase(db);
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

function registerIPCHandlers() {
  // Everything the page can do that has nothing to do with Electron is defined once, in core/handlers.ts,
  // and is also what the headless server answers over HTTP. Only the desktop-specific channels follow.
  for (const [channel, handler] of Object.entries(createHandlers(services))) {
    ipcMain.handle(channel, (_event, ...args: unknown[]) => handler(...args));
  }

  // Database location handlers
  ipcMain.handle('dbLocation:get', () => ({
    path: getEffectiveDbPath(),
    isDefault: isUsingDefaultLocation(),
    defaultPath: getDefaultDbPath(),
    sizeBytes: getDbFileSizeBytes(),
  }));

  ipcMain.handle('dbLocation:browseExisting', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose an existing Sweeper database file',
      properties: ['openFile'],
      filters: [{ name: 'SQLite Database', extensions: ['db', 'sqlite', 'sqlite3'] }],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('dbLocation:browseNew', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Choose where to store the Sweeper database',
      defaultPath: 'sweeper.db',
      filters: [{ name: 'SQLite Database', extensions: ['db'] }],
    });
    return result.canceled ? null : result.filePath ?? null;
  });

  ipcMain.handle('dbLocation:set', (_, newPath: string) => {
    if (db) {
      saveDatabase(db);
    }
    setDbPath(newPath);
    app.relaunch();
    app.exit();
    return { success: true };
  });

  ipcMain.handle('dbLocation:resetToDefault', () => {
    if (db) {
      saveDatabase(db);
    }
    resetToDefaultDbPath();
    app.relaunch();
    app.exit();
    return { success: true };
  });

  // App / update handlers
  ipcMain.handle('app:getVersion', () => app.getVersion());
  ipcMain.handle('updates:check', () => checkForUpdatesNow());
}
