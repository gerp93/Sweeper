import { randomBytes, scrypt, timingSafeEqual } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

// The web password. Stored only as a salted scrypt hash, in auth.json in the data folder (mode 0600), not in the
// database: the sql.js database lives in the server's memory and is rewritten as a whole, so a second process (the
// `set-password` command) must never write it, and keeping the hash out of it also keeps the data file the same
// as the desktop app's, so a database can move either way. Same hashing as FileShuttle's hub.

export const MIN_PASSWORD_LENGTH = 12;
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const COST = 16384;
const FORMAT = 'scrypt';

function derive(password: string, salt: Buffer, cost: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, KEY_BYTES, { N: cost }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/** Returns a problem with a proposed password, or null when it is acceptable. */
export function validatePassword(password: string): string | null {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return `The password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (password.length > 256) return 'The password must be at most 256 characters.';
  return null;
}

/** `scrypt$<cost>$<salt hex>$<hash hex>`: a random salt each time; the password itself is never stored. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, COST);
  return [FORMAT, String(COST), salt.toString('hex'), key.toString('hex')].join('$');
}

/** Constant-time check of a password against a stored hash. A missing or malformed hash never matches. */
export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  if (typeof password !== 'string' || password.length === 0 || password.length > 1024) return false;
  if (!stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== FORMAT) return false;
  const cost = Number(parts[1]);
  if (!Number.isInteger(cost) || cost < 1024 || cost > 1 << 20 || (cost & (cost - 1)) !== 0) return false;
  if (!/^[0-9a-f]+$/.test(parts[2]) || !/^[0-9a-f]+$/.test(parts[3])) return false;
  const salt = Buffer.from(parts[2], 'hex');
  const expected = Buffer.from(parts[3], 'hex');
  if (salt.length === 0 || expected.length !== KEY_BYTES) return false;
  const actual = await derive(password, salt, cost);
  return timingSafeEqual(actual, expected);
}

/** The sign-in file in the data folder. Read on every sign-in, so a new password takes effect with no restart. */
export class AuthStore {
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'auth.json');
  }

  private read(): { passwordHash?: string; changedAt?: string } {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { passwordHash?: unknown; changedAt?: unknown };
      return {
        passwordHash: typeof parsed.passwordHash === 'string' ? parsed.passwordHash : undefined,
        changedAt: typeof parsed.changedAt === 'string' ? parsed.changedAt : undefined,
      };
    } catch {
      return {};
    }
  }

  isPasswordSet(): boolean {
    return !!this.read().passwordHash;
  }

  async check(password: string): Promise<boolean> {
    return verifyPassword(password, this.read().passwordHash);
  }

  /** Validates, hashes and saves (atomically, mode 0600). Throws a readable message for a bad password. */
  async set(password: string): Promise<void> {
    const problem = validatePassword(password);
    if (problem) throw new Error(problem);
    const passwordHash = await hashPassword(password);
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o750 });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ passwordHash, changedAt: new Date().toISOString() }, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmp, this.file);
  }
}
