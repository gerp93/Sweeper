import * as fs from 'fs';
import * as path from 'path';
import { ServerConfig } from './config';
import { loadInitSqlJs } from './sqlWasm';

// A consistent copy of the database, for the box's nightly backup. The server saves its database by replacing the
// file in one rename, so the file on disk is always one complete save; this command still never copies it as a
// raw file: it opens it, checks it ("PRAGMA integrity_check"), writes a fresh serialization to a hidden temporary
// name, checks THAT, and only then renames it into place, so a half-written or damaged copy can never be taken
// for a backup. It refuses to run when the backup folder is missing or (if configured) is not a separate mounted
// drive, so a drive that is unplugged can never fill the internal disk. It prints no data, only file names and sizes.

export class BackupError extends Error {}

const BACKUP_NAME = /^sweeper-\d{4}-\d{2}-\d{2}-\d{4}\.db$/;

export function backupStamp(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`;
}

/** True when `dir` is its own mounted file system (its device differs from its parent's). */
export function isMountPoint(dir: string): boolean {
  try {
    return fs.statSync(dir).dev !== fs.statSync(path.dirname(dir)).dev;
  } catch {
    return false;
  }
}

async function integrityOk(bytes: Uint8Array): Promise<boolean> {
  const SQL = await loadInitSqlJs()();
  const db = new SQL.Database(bytes);
  try {
    const result = db.exec('PRAGMA integrity_check');
    if (String(result[0]?.values[0]?.[0]) !== 'ok') return false;
    // The app's own tables must be there, so an empty or foreign file is not accepted as a backup.
    const tables = db.exec(`SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('accounts','transactions')`);
    return Number(tables[0]?.values[0]?.[0]) === 2;
  } finally {
    db.close();
  }
}

export interface BackupResult {
  file: string;
  bytes: number;
  pruned: number;
}

export async function runBackup(config: ServerConfig, now: Date = new Date()): Promise<BackupResult> {
  const out = config.backupDir;
  if (!out) throw new BackupError('No backup folder is set (SWEEPER_SERVER_BACKUP_DIR in /etc/sweeper-server/server.env); nothing was written.');
  if (config.backupRequireMount && !isMountPoint(config.backupRequireMount)) {
    throw new BackupError(`${config.backupRequireMount} is not mounted (is the external drive plugged in?); no backup was written and nothing was copied to the internal disk.`);
  }
  if (!fs.existsSync(out) || !fs.statSync(out).isDirectory()) {
    throw new BackupError(`The backup folder ${out} does not exist; it is created by hand, never by this command. Nothing was written.`);
  }
  const source = path.join(config.dataDir, 'sweeper.db');
  if (!fs.existsSync(source)) throw new BackupError(`There is no database at ${source} yet; nothing to back up.`);

  const original = new Uint8Array(fs.readFileSync(source));
  if (!(await integrityOk(original))) throw new BackupError('The database failed its integrity check, so no backup was written.');

  // A fresh serialization of what was read (the same bytes sql.js would save), not a raw copy of the live file.
  const SQL = await loadInitSqlJs()();
  const db = new SQL.Database(original);
  let data: Uint8Array;
  try {
    data = db.export();
  } finally {
    db.close();
  }

  const stamp = backupStamp(now);
  const tmp = path.join(out, `.sweeper-${stamp}.tmp`);
  const final = path.join(out, `sweeper-${stamp}.db`);
  try {
    fs.writeFileSync(tmp, Buffer.from(data), { mode: 0o600 });
    if (!(await integrityOk(new Uint8Array(fs.readFileSync(tmp))))) {
      throw new BackupError('The new backup failed its integrity check, so it was removed.');
    }
    fs.renameSync(tmp, final);
  } finally {
    fs.rmSync(tmp, { force: true });
  }

  // Keep the newest `backupKeepDays` days; only files this command made are ever deleted.
  const cutoff = now.getTime() - config.backupKeepDays * 24 * 60 * 60 * 1000;
  let pruned = 0;
  for (const name of fs.readdirSync(out)) {
    if (!BACKUP_NAME.test(name) || name === path.basename(final)) continue;
    const file = path.join(out, name);
    try {
      if (fs.statSync(file).mtimeMs < cutoff) {
        fs.rmSync(file);
        pruned++;
      }
    } catch {
      // gone already
    }
  }
  return { file: final, bytes: data.length, pruned };
}
