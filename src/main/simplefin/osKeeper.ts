import { safeStorage } from 'electron';
import { AccessUrlKeeper } from './store';

// The desktop app's credential keeper: the access URL is encrypted with the operating system's secret store
// (DPAPI on Windows, Keychain on macOS, the keyring on Linux) and only decrypted in memory, right before a
// request. Fails closed: with no real secret store nothing is saved. Unchanged from when this lived in store.ts.

function isSecureStorageAvailable(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  // On Linux without a keyring Electron falls back to a fixed key, which is not real protection.
  if (process.platform === 'linux') {
    const backend = (safeStorage as unknown as { getSelectedStorageBackend?: () => string }).getSelectedStorageBackend?.();
    if (backend === 'basic_text' || backend === 'unknown') return false;
  }
  return true;
}

export const osKeeper: AccessUrlKeeper = {
  managedExternally: false,
  isAvailable: isSecureStorageAvailable,
  seal(accessUrl: string): string {
    if (!isSecureStorageAvailable()) {
      throw new Error("This computer has no secure place to keep the connection, so it wasn't saved.");
    }
    return safeStorage.encryptString(accessUrl).toString('base64');
  },
  open(sealed: string | undefined): string | null {
    if (typeof sealed !== 'string') return null;
    try {
      return safeStorage.decryptString(Buffer.from(sealed, 'base64'));
    } catch {
      return null;
    }
  },
};
