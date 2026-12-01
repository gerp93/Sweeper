import * as fs from 'fs';
import * as path from 'path';
import { AccessUrlKeeper } from '../main/simplefin/store';
import { CREDENTIAL_NAME, ServerConfig } from './config';
import { splitAccessUrl } from '../shared/simplefin';

/**
 * The server's credential keeper. A box has no OS secret store, so the SimpleFIN access URL is provided from
 * outside, by the box's secrets vault (Holocron's docs/secrets-vault.md): the Infisical agent renders it into a
 * file, or systemd hands it over with LoadCredential=, or (last resort) it is an environment variable. The server
 * only ever READS it, again before each sync, so a rotated value is picked up without a restart; it never writes it
 * to the data folder, the database, a log or the page.
 *
 * Order: the file (SWEEPER_SERVER_SIMPLEFIN_ACCESS_URL_FILE), then $CREDENTIALS_DIRECTORY/simplefin-access-url,
 * then SWEEPER_SERVER_SIMPLEFIN_ACCESS_URL. The first one that holds a usable access URL wins.
 */
export interface VaultKeeper extends AccessUrlKeeper {
  /** Where the credential is coming from right now (never the value itself), or null when there is none. */
  source(): 'file' | 'systemd credential' | 'environment' | null;
}

export function createVaultKeeper(config: Pick<ServerConfig, 'accessUrlFile' | 'accessUrlEnv'>, env: NodeJS.ProcessEnv = process.env): VaultKeeper {
  const sources: Array<{ name: 'file' | 'systemd credential' | 'environment'; read: () => string | null }> = [
    { name: 'file', read: () => readLine(config.accessUrlFile) },
    {
      name: 'systemd credential',
      read: () => (env.CREDENTIALS_DIRECTORY ? readLine(path.join(env.CREDENTIALS_DIRECTORY, CREDENTIAL_NAME)) : null),
    },
    { name: 'environment', read: () => config.accessUrlEnv },
  ];

  function find(): { name: 'file' | 'systemd credential' | 'environment'; value: string } | null {
    for (const source of sources) {
      const value = source.read()?.trim();
      if (value && looksLikeAccessUrl(value)) return { name: source.name, value };
    }
    return null;
  }
  const read = (): string | null => find()?.value ?? null;

  return {
    managedExternally: true,
    isAvailable: () => read() !== null,
    seal(): string {
      throw new Error('This server takes its SimpleFIN connection from the secrets vault; the page cannot set it.');
    },
    open: () => read(),
    source: () => find()?.name ?? null,
  };
}

function readLine(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/)[0] ?? null;
  } catch {
    return null;
  }
}

function looksLikeAccessUrl(value: string): boolean {
  try {
    splitAccessUrl(value);
    return true;
  } catch {
    return false;
  }
}
