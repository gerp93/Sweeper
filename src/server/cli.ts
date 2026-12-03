import * as fs from 'fs';
import * as path from 'path';
import { APP_VERSION, ConfigError, applyEnvFile, parseServerConfig, ServerConfig } from './config';
import { AuthStore } from './password';
import { BackupError, runBackup } from './backup';
import { DB_FILE, prepareDataDir, startServer } from './server';
import { createVaultKeeper } from './vaultKeeper';
import { loadInitSqlJs } from './sqlWasm';
import { claimSetupToken } from '../main/simplefin/client';

export const USAGE = `Sweeper server ${APP_VERSION}

Usage: sweeper-server <command>

  serve          run the server (what the systemd unit runs): the web page, the sign-in, and the SimpleFIN import on its own timer
  set-password   set the password for the web page (typed twice, or one line on stdin). Run as the service user:
                   sudo -u sweeper-server sweeper-server set-password
  backup         write one consistent, checked copy of the database to the backup folder and remove the old ones
  check          show how the server is set up (password set? SimpleFIN credential found? backup folder?). Prints no secrets or data
  claim-token    trade a SimpleFIN setup token (typed hidden, or one line on stdin) for the access URL and print it, for the
                 owner to put in the secrets vault. Prints to a terminal only. With --write <file> it saves it there
                 instead (mode 0600) and prints nothing
  import-db <file> [--replace]
                 put an existing Sweeper database (the desktop app's sweeper.db) in the data folder. STOP the service first.
                 Refuses to overwrite a database that already has data unless --replace. Prints no data
  --version      print the version

Settings come from the environment (see /etc/sweeper-server/server.env): SWEEPER_SERVER_DATA_DIR, SWEEPER_SERVER_PORT,
SWEEPER_SERVER_HOST, SWEEPER_SERVER_WEB_DIR, SWEEPER_SERVER_ALLOWED_LOGINS, SWEEPER_SERVER_BACKUP_DIR,
SWEEPER_SERVER_BACKUP_KEEP_DAYS, SWEEPER_SERVER_BACKUP_REQUIRE_MOUNT. The SimpleFIN access URL is read from
SWEEPER_SERVER_SIMPLEFIN_ACCESS_URL_FILE (default /run/sweeper-server/simplefin-access-url, written by the vault's agent),
a systemd credential named simplefin-access-url, or SWEEPER_SERVER_SIMPLEFIN_ACCESS_URL.
The server listens on a loopback address only; publish it with "tailscale serve" (never Funnel).
`;

function sameFile(a: string, b: string): boolean {
  const real = (p: string): string => {
    try {
      return fs.realpathSync(path.resolve(p));
    } catch {
      return path.resolve(p);
    }
  };
  return real(a) === real(b);
}

/** True when running as a Node single executable. Older Node has no node:sea. */
function runningAsSea(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return (require('node:sea') as { isSea(): boolean }).isSea();
  } catch {
    return false;
  }
}

/** The arguments after the program name, whether run as `node file.cjs ...` or as a single executable. */
export function userArgs(argv: string[], execPath: string = process.execPath, isSea: boolean = runningAsSea()): string[] {
  // A single executable always gets its own name again in argv[1], exactly as typed (a bare `sweeper-server`
  // from PATH), which no path comparison can match. So skip it outright.
  if (isSea) return argv.slice(2);
  const first = argv[1];
  const skip = first !== undefined && (sameFile(first, execPath) || /\.[cm]?js$/.test(first));
  return argv.slice(skip ? 2 : 1);
}

function readLineFromStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (data += chunk));
    process.stdin.on('end', () => resolve(data.split(/\r?\n/)[0] ?? ''));
    process.stdin.on('error', reject);
  });
}

/** Reads a line from the terminal without echoing it. */
function promptHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stderr.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const finish = (err?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      process.stderr.write('\n');
      if (err) reject(err);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') return finish();
        if (ch === '\u0003') return finish(new Error('cancelled'));
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

/** A secret line: hidden on a terminal, one line from stdin otherwise. */
async function readSecret(question: string): Promise<string> {
  return process.stdin.isTTY ? promptHidden(question) : readLineFromStdin();
}

async function serveCommand(config: ServerConfig): Promise<number> {
  const server = await startServer(config);
  console.log(
    `Sweeper server ${APP_VERSION} listening on ${server.address.host}:${server.address.port}` +
      (server.hasPassword() ? '' : ' (no password set yet: nobody can sign in. Run: sudo -u sweeper-server sweeper-server set-password)')
  );
  const source = server.keeper.source();
  console.log(source ? `SimpleFIN connection: provided by the ${source}.` : 'SimpleFIN connection: none provided (automated import is off until the vault provides it).');
  return new Promise<number>((resolve) => {
    const stop = (signal: string) => {
      console.log(`${signal}: stopping.`);
      void server.stop().then(
        () => resolve(0),
        (err) => {
          console.error(err instanceof Error ? err.message : String(err));
          resolve(1);
        }
      );
    };
    process.once('SIGTERM', () => stop('SIGTERM'));
    process.once('SIGINT', () => stop('SIGINT'));
  });
}

async function setPasswordCommand(config: ServerConfig): Promise<number> {
  let password: string;
  if (process.stdin.isTTY) {
    password = await promptHidden('New password: ');
    const again = await promptHidden('Repeat it: ');
    if (password !== again) {
      console.error('The two passwords do not match; nothing was changed.');
      return 1;
    }
  } else {
    password = await readLineFromStdin();
  }
  prepareDataDir(config);
  await new AuthStore(config.dataDir).set(password); // throws a readable message if too short or too long
  console.log('Password saved. It is used for the next sign-in; no restart is needed.');
  return 0;
}

async function backupCommand(config: ServerConfig): Promise<number> {
  const result = await runBackup(config);
  console.log(`Backup written: ${result.file} (${result.bytes} bytes); ${result.pruned} old backup(s) removed.`);
  return 0;
}

function checkCommand(config: ServerConfig): number {
  const dbFile = path.join(config.dataDir, DB_FILE);
  const keeper = createVaultKeeper(config);
  const source = keeper.source();
  console.log(`Version:            ${APP_VERSION}`);
  console.log(`Listens on:         ${config.host}:${config.port} (loopback only)`);
  console.log(`Data folder:        ${config.dataDir}${fs.existsSync(config.dataDir) ? '' : ' (not created yet)'}`);
  console.log(`Database file:      ${fs.existsSync(dbFile) ? `present, ${fs.statSync(dbFile).size} bytes` : 'not created yet'}`);
  console.log(`Web password:       ${new AuthStore(config.dataDir).isPasswordSet() ? 'set' : 'NOT SET (nobody can sign in)'}`);
  console.log(`Web files:          ${fs.existsSync(path.join(config.webDir, 'index.html')) ? config.webDir : `MISSING in ${config.webDir}`}`);
  console.log(`SimpleFIN access:   ${source ? `found (${source})` : 'not provided (from the vault file, a systemd credential or the environment)'}`);
  console.log(
    `Backups:            ${config.backupDir ? `${config.backupDir}, ${config.backupKeepDays} days kept${config.backupRequireMount ? `, needs ${config.backupRequireMount} mounted` : ''}` : 'no folder set'}`
  );
  console.log(`Allowed logins:     ${config.allowedLogins.length ? `${config.allowedLogins.length} listed` : 'anyone on the tailnet who knows the password'}`);
  return 0;
}

async function claimTokenCommand(args: string[]): Promise<number> {
  let writeTo: string | null = null;
  let force = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--write') writeTo = args[++i] ?? null;
    else if (args[i] === '--force') force = true;
    else {
      console.error('Usage: sweeper-server claim-token [--write <file> [--force]]');
      return 2;
    }
  }
  if (!writeTo && !process.stdout.isTTY) {
    console.error('Refusing to print the access URL to something that is not a terminal (it could end up in a log). Use --write <file>, or run it in a terminal.');
    return 2;
  }
  if (writeTo && fs.existsSync(writeTo) && !force) {
    console.error(`${writeTo} already exists; nothing was claimed. Use --force to replace it.`);
    return 1;
  }
  const token = (await readSecret('SimpleFIN setup token: ')).trim();
  if (!token) {
    console.error('No token was given.');
    return 1;
  }
  const accessUrl = await claimSetupToken(token); // a token works once; the error text never contains it
  if (writeTo) {
    const tmp = `${writeTo}.tmp`;
    fs.writeFileSync(tmp, accessUrl + '\n', { mode: 0o600 });
    fs.renameSync(tmp, writeTo);
    console.log(`The access URL was saved to ${writeTo} (mode 0600). It is not shown.`);
  } else {
    console.log(accessUrl);
    console.error('This is the SimpleFIN access URL. Put it in the vault now; do not paste it into a chat, a file in git or a command line.');
  }
  return 0;
}

async function importDbCommand(config: ServerConfig, args: string[]): Promise<number> {
  const replace = args.includes('--replace');
  const files = args.filter((a) => !a.startsWith('--'));
  if (files.length !== 1 || args.some((a) => a.startsWith('--') && a !== '--replace')) {
    console.error('Usage: sweeper-server import-db <file> [--replace]');
    return 2;
  }
  const source = files[0];
  if (!fs.existsSync(source)) {
    console.error(`${source} does not exist.`);
    return 1;
  }
  const bytes = new Uint8Array(fs.readFileSync(source));
  const SQL = await loadInitSqlJs()();
  let db;
  try {
    db = new SQL.Database(bytes);
    if (String(db.exec('PRAGMA integrity_check')[0]?.values[0]?.[0]) !== 'ok') {
      console.error('That file failed its integrity check; nothing was imported.');
      return 1;
    }
    const tables = db.exec(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('accounts','transactions')`);
    if (Number(tables[0]?.values[0]?.[0]) !== 2) {
      console.error('That file is not a Sweeper database (no accounts and transactions tables); nothing was imported.');
      return 1;
    }
  } catch {
    console.error('That file could not be read as a database; nothing was imported.');
    return 1;
  } finally {
    db?.close();
  }
  const target = prepareDataDir(config);
  if (fs.existsSync(target) && fs.statSync(target).size > 0 && !replace) {
    console.error(`${target} already exists; nothing was changed. Use --replace to replace it (a copy is kept beside it as ${DB_FILE}.before-import).`);
    return 1;
  }
  if (fs.existsSync(target)) fs.copyFileSync(target, `${target}.before-import`);
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, Buffer.from(bytes), { mode: 0o600 });
  fs.renameSync(tmp, target);
  console.log(`Database imported to ${target} (${bytes.length} bytes). Start the service.`);
  return 0;
}

export async function runCli(args: string[]): Promise<number> {
  const [command, ...rest] = args;
  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(`sweeper-server ${APP_VERSION}`);
    return 0;
  }
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    console.log(USAGE);
    return command ? 0 : 2;
  }
  try {
    // Under systemd the settings file is already in the environment; run by hand it is read here, so `check` and `backup` agree with the service.
    applyEnvFile();
    const config = parseServerConfig();
    switch (command) {
      case 'serve':
        return await serveCommand(config);
      case 'set-password':
        return await setPasswordCommand(config);
      case 'backup':
        return await backupCommand(config);
      case 'check':
        return checkCommand(config);
      case 'claim-token':
        return await claimTokenCommand(rest);
      case 'import-db':
        return await importDbCommand(config, rest);
      default:
        console.error(`Unknown command "${command}".\n\n${USAGE}`);
        return 2;
    }
  } catch (err) {
    if (err instanceof ConfigError || err instanceof BackupError) {
      console.error(err.message);
      return 1;
    }
    // Messages from the password and SimpleFIN code are written to be shown; anything else is a plain error.
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
