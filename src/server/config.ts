import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';

/** The version baked in by `npm run build:server` (vite.server.config.ts); "0.0.0-dev" when run from source. */
export const APP_VERSION: string = process.env.APP_VERSION || '0.0.0-dev';

export const DEFAULT_DATA_DIR = '/var/lib/sweeper-server';
export const DEFAULT_WEB_DIR = '/usr/lib/sweeper-server/web';
export const DEFAULT_HOST = '127.0.0.1';
/** Next to FileShuttle (8765) and Shipwatch (8780) on the house server; nothing else on the box uses it. */
export const DEFAULT_PORT = 8770;
export const DEFAULT_BACKUP_KEEP_DAYS = 14;
/** The file the box's secrets vault writes the SimpleFIN access URL to (one line). */
export const DEFAULT_ACCESS_URL_FILE = '/run/sweeper-server/simplefin-access-url';
/** The file systemd's LoadCredential= would provide, inside $CREDENTIALS_DIRECTORY. */
export const CREDENTIAL_NAME = 'simplefin-access-url';

export interface ServerConfig {
  /** Everything the server writes: the database, its SimpleFIN state and the sign-in file. */
  dataDir: string;
  port: number;
  /** Always a loopback address unless SWEEPER_SERVER_ALLOW_NON_LOOPBACK=1. */
  host: string;
  /** The built web UI. */
  webDir: string;
  /** Tailscale logins allowed in; empty means no restriction beyond the password. */
  allowedLogins: string[];
  /** Where `backup` writes consistent copies of the database. Null: the backup command refuses to run. */
  backupDir: string | null;
  backupKeepDays: number;
  /** If set, the backup command refuses unless this folder is a separate mounted drive (so a missing drive can never fill the internal disk). */
  backupRequireMount: string | null;
  /** Where to read the SimpleFIN access URL from, in order: this file, $CREDENTIALS_DIRECTORY, the environment variable. */
  accessUrlFile: string;
  accessUrlEnv: string | null;
}

export class ConfigError extends Error {}

/** 127.0.0.0/8, ::1 and "localhost". A host NAME is never trusted to be loopback (except localhost). */
export function isLoopbackHost(host: string): boolean {
  const h = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (h.toLowerCase() === 'localhost') return true;
  const family = net.isIP(h);
  if (family === 4) return h.split('.')[0] === '127';
  if (family === 6) {
    const lower = h.toLowerCase();
    return lower === '::1' || /^(0{0,4}:){1,6}0{0,3}1$/.test(lower) || lower.startsWith('::ffff:127.');
  }
  return false;
}

function absolute(name: string, value: string): string {
  if (!path.isAbsolute(value)) throw new ConfigError(`${name} must be an absolute path (got "${value}").`);
  return path.normalize(value);
}

export function validatePort(port: number): string | null {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return 'The port must be a whole number from 1024 to 65535.';
  return null;
}

/**
 * Reads the server's settings from its environment (the systemd unit loads /etc/sweeper-server/server.env). The
 * server holds bank data, so it will not listen on anything but a loopback address; reach it from other machines
 * with `tailscale serve` (never Funnel). Nothing secret is a setting: the SimpleFIN credential is only ever read
 * from a file or variable that the box's vault provides, and the web password is a hash in the data folder.
 */
export function parseServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const get = (name: string): string | undefined => env[name]?.trim() || undefined;

  const dataDir = absolute('SWEEPER_SERVER_DATA_DIR', get('SWEEPER_SERVER_DATA_DIR') ?? DEFAULT_DATA_DIR);
  const webDir = absolute('SWEEPER_SERVER_WEB_DIR', get('SWEEPER_SERVER_WEB_DIR') ?? DEFAULT_WEB_DIR);

  const portText = get('SWEEPER_SERVER_PORT');
  const port = portText ? Number(portText) : DEFAULT_PORT;
  const portProblem = validatePort(port);
  if (portProblem) throw new ConfigError(`SWEEPER_SERVER_PORT: ${portProblem}`);

  const host = get('SWEEPER_SERVER_HOST') ?? DEFAULT_HOST;
  if (!isLoopbackHost(host) && env.SWEEPER_SERVER_ALLOW_NON_LOOPBACK !== '1') {
    throw new ConfigError(
      `SWEEPER_SERVER_HOST "${host}" is not a loopback address. This server holds bank data, so it only listens on ` +
        `127.0.0.1 / ::1 and is reached through "tailscale serve" (never Funnel). ` +
        `To override on purpose, also set SWEEPER_SERVER_ALLOW_NON_LOOPBACK=1.`
    );
  }

  const keepText = get('SWEEPER_SERVER_BACKUP_KEEP_DAYS');
  const backupKeepDays = keepText ? Number(keepText) : DEFAULT_BACKUP_KEEP_DAYS;
  if (!Number.isInteger(backupKeepDays) || backupKeepDays < 1 || backupKeepDays > 3650) {
    throw new ConfigError('SWEEPER_SERVER_BACKUP_KEEP_DAYS must be a whole number of days from 1 to 3650.');
  }

  const backupDirText = get('SWEEPER_SERVER_BACKUP_DIR');
  const requireMountText = get('SWEEPER_SERVER_BACKUP_REQUIRE_MOUNT');

  return {
    dataDir,
    port,
    host,
    webDir,
    allowedLogins: (get('SWEEPER_SERVER_ALLOWED_LOGINS') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    backupDir: backupDirText ? absolute('SWEEPER_SERVER_BACKUP_DIR', backupDirText) : null,
    backupKeepDays,
    backupRequireMount: requireMountText ? absolute('SWEEPER_SERVER_BACKUP_REQUIRE_MOUNT', requireMountText) : null,
    accessUrlFile: absolute(
      'SWEEPER_SERVER_SIMPLEFIN_ACCESS_URL_FILE',
      get('SWEEPER_SERVER_SIMPLEFIN_ACCESS_URL_FILE') ?? DEFAULT_ACCESS_URL_FILE
    ),
    accessUrlEnv: get('SWEEPER_SERVER_SIMPLEFIN_ACCESS_URL') ?? null,
  };
}

export const DEFAULT_ENV_FILE = '/etc/sweeper-server/server.env';

/**
 * Reads KEY=value lines (comments and blank lines ignored, one pair of quotes stripped) into `env` WITHOUT replacing
 * anything already there. systemd loads the settings file for the service, but a person running `sweeper-server check`
 * or `backup` by hand in a shell does not get it, and would see the defaults and a wrong answer. The same file, the same
 * names: nothing new to configure. A missing or unreadable file is fine (the defaults apply).
 */
export function applyEnvFile(env: NodeJS.ProcessEnv = process.env, file: string = env.SWEEPER_SERVER_ENV_FILE?.trim() || DEFAULT_ENV_FILE): number {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return 0;
  }
  let applied = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match || env[match[1]] !== undefined) continue;
    let value = match[2].trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    env[match[1]] = value;
    applied++;
  }
  return applied;
}
