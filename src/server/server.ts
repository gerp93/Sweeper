import * as fs from 'fs';
import * as path from 'path';
import { Database } from 'sql.js';
import { createHandlers, HandlerMap, Services } from '../main/core/handlers';
import { createServices } from '../main/core/services';
import { initDatabase, saveDatabase, setAtomicSave } from '../main/database/schema';
import { SimplefinStore } from '../main/simplefin/store';
import { APP_VERSION, ServerConfig } from './config';
import { AuthStore } from './password';
import { WebServer } from './httpServer';
import { loadSqlWasm } from './sqlWasm';
import { createVaultKeeper, VaultKeeper } from './vaultKeeper';

export interface RunningServer {
  db: Database;
  services: Services;
  keeper: VaultKeeper;
  /** Where the HTTP server is actually listening. */
  address: { host: string; port: number };
  /** True once a password has been set (nobody can sign in before). */
  hasPassword(): boolean;
  /** Stops the schedule and the web server, then saves the database. */
  stop(): Promise<void>;
}

export const DB_FILE = 'sweeper.db';

/** Creates the data folder (private to the service user) and returns the database path. */
export function prepareDataDir(config: ServerConfig): string {
  fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o750 });
  return path.join(config.dataDir, DB_FILE);
}

/**
 * Starts the server: opens the database, builds the same services the desktop app uses, serves the page and the
 * API behind the password sign-in, and runs the SimpleFIN import on its own timer (once at start if it is due,
 * then whenever 24 hours have passed since the last good import: src/main/simplefin/syncService.ts, unchanged).
 * Nothing is reachable until a password has been set with `set-password`.
 */
export async function startServer(config: ServerConfig, log: (message: string) => void = (m) => console.log(m)): Promise<RunningServer> {
  loadSqlWasm();
  setAtomicSave(true);
  const dbPath = prepareDataDir(config);
  const db = await initDatabase(dbPath);

  const keeper = createVaultKeeper(config);
  const store = new SimplefinStore(path.join(config.dataDir, 'simplefin.json'), keeper);
  let web: WebServer | null = null;
  const services = createServices(db, store, (result) => web?.broadcast('syncFinished', result));

  const handlers: HandlerMap = {
    ...createHandlers(services),
    // The two desktop-app channels that still make sense here. The database location and the app updater do not:
    // the server's data folder and its version are the box's business (a .deb), not the page's.
    'app:getVersion': () => APP_VERSION,
    'updates:check': () => ({ status: 'unsupported' }),
  };

  const auth = new AuthStore(config.dataDir);
  web = new WebServer({
    port: config.port,
    host: config.host,
    staticDir: config.webDir,
    handlers,
    version: APP_VERSION,
    isPasswordSet: () => auth.isPasswordSet(),
    checkPassword: (password) => auth.check(password),
    getAllowedLogins: () => config.allowedLogins,
    onError: (message) => log(`web: ${message}`),
  });
  let port: number;
  try {
    port = await web.start();
  } catch (err) {
    saveDatabase(db);
    db.close();
    throw err;
  }

  // After the page is up, so a slow or failed import never holds up starting. Never throws.
  void services.simplefinSyncService.syncOnLaunch();
  services.simplefinSyncService.startSchedule();

  let stopped = false;
  return {
    db,
    services,
    keeper,
    address: { host: config.host, port },
    hasPassword: () => auth.isPasswordSet(),
    async stop() {
      if (stopped) return;
      stopped = true;
      services.simplefinSyncService.stopSchedule();
      await web?.stop();
      saveDatabase(db);
      db.close();
    },
  };
}
