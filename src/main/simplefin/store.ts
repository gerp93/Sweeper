import * as fs from 'fs';
import * as path from 'path';
import { SimplefinAccountInfo, SimplefinSyncResult } from '../../shared/types/simplefinStatus';

// The SimpleFIN connection lives in its own small file (simplefin.json), not in the database: the database
// may sit in a synced or shared folder, and the access URL is a credential. This file holds the connection's
// state (accounts, choices, last result) and, on the desktop, the access URL sealed by the OS secret store.
//
// WHERE THE CREDENTIAL COMES FROM is the only thing that differs between the desktop app and the server, so
// it is a plug (AccessUrlKeeper):
//   - the desktop app seals it with the OS secret store (DPAPI, Keychain, the Linux keyring): osKeeper.ts;
//   - the headless server has no OS secret store; it reads it from a file or environment variable that the
//     box's secrets vault provides, and never writes it anywhere: src/server/vaultKeeper.ts.
// Either way the access URL is only ever in memory, right before a request, and is never logged.

export interface AccessUrlKeeper {
  /** True when the credential is provided from outside (the server's vault) and cannot be set or removed from the page. */
  readonly managedExternally: boolean;
  /** Whether a credential can be kept here at all (false on a computer with no real secret store). */
  isAvailable(): boolean;
  /** Seals a new access URL for the state file. Throws when it can't be kept safely, or is externally managed. */
  seal(accessUrl: string): string;
  /** The access URL, from what seal() returned (desktop) or from the outside source (server). Null if unreadable. */
  open(sealed: string | undefined): string | null;
}

interface StoredConnection {
  version: 1;
  // Sealed access URL. Absent when the credential is managed externally (the server's vault).
  encryptedAccessUrl?: string;
  connectedAt: string;
  accounts: SimplefinAccountInfo[];
  selectedAccountIds: string[];
  reconcileAccountId?: string | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastResult: SimplefinSyncResult | null;
}

export type ConnectionState = Omit<StoredConnection, 'encryptedAccessUrl'>;

export class SimplefinStore {
  constructor(private readonly filePath: string, private readonly keeper: AccessUrlKeeper) {}

  get managedExternally(): boolean {
    return this.keeper.managedExternally;
  }

  isSecureStorageAvailable(): boolean {
    return this.keeper.isAvailable();
  }

  private read(): StoredConnection | null {
    let parsed: StoredConnection | null = null;
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as StoredConnection;
      if (parsed?.version !== 1) parsed = null;
    } catch {
      parsed = null;
    }
    if (this.keeper.managedExternally) {
      // Connected exactly when the vault provides the credential. The state file may not exist yet.
      if (this.keeper.open(undefined) === null) return null;
      parsed = parsed ?? {
        version: 1,
        connectedAt: new Date().toISOString(),
        accounts: [],
        selectedAccountIds: [],
        lastAttemptAt: null,
        lastSuccessAt: null,
        lastResult: null,
      };
    } else if (!parsed || typeof parsed.encryptedAccessUrl !== 'string') {
      return null;
    }
    return {
      ...parsed,
      accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
      selectedAccountIds: Array.isArray(parsed.selectedAccountIds) ? parsed.selectedAccountIds : [],
    };
  }

  private write(conn: StoredConnection): void {
    const tmp = `${this.filePath}.tmp`;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(conn, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  getConnection(): ConnectionState | null {
    const conn = this.read();
    if (!conn) return null;
    const { encryptedAccessUrl: _omit, ...rest } = conn;
    return rest;
  }

  saveNewConnection(accessUrl: string, accounts: SimplefinAccountInfo[]): void {
    if (!this.keeper.isAvailable()) {
      throw new Error("This computer has no secure place to keep the connection, so it wasn't saved.");
    }
    const sealed = this.keeper.seal(accessUrl);
    this.write({
      version: 1,
      encryptedAccessUrl: sealed,
      connectedAt: new Date().toISOString(),
      accounts,
      // One account (the usual case) is imported without asking; several wait for a choice.
      selectedAccountIds: accounts.length === 1 ? [accounts[0].id] : [],
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastResult: null,
    });
  }

  getAccessUrl(): string | null {
    const conn = this.read();
    if (!conn) return null;
    return this.keeper.open(conn.encryptedAccessUrl);
  }

  updateConnection(
    patch: Partial<
      Pick<StoredConnection, 'accounts' | 'selectedAccountIds' | 'reconcileAccountId' | 'lastAttemptAt' | 'lastSuccessAt' | 'lastResult'>
    >
  ): void {
    const conn = this.read();
    if (!conn) return;
    this.write({ ...conn, ...patch });
  }

  deleteConnection(): void {
    try {
      fs.rmSync(this.filePath, { force: true });
    } catch {
      // Nothing saved.
    }
  }
}
