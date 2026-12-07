import crypto from 'node:crypto';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;

export interface ScryptHashResult {
  passwordHash: string;
  passwordSalt: string;
  hashAlgorithm: 'scrypt';
}

/**
 * Hashes a password with a unique cryptographically random 16-byte salt using scrypt.
 * Format: scrypt$N$r$p$hexDerivedKey
 */
export function hashPasswordScrypt(plainPassword: string): ScryptHashResult {
  if (!plainPassword || typeof plainPassword !== 'string') {
    throw new Error('Password must be a non-empty string.');
  }

  const salt = crypto.randomBytes(SALT_BYTES).toString('hex');
  const derived = crypto.scryptSync(plainPassword, salt, KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024,
  });

  return {
    passwordHash: `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${derived.toString('hex')}`,
    passwordSalt: salt,
    hashAlgorithm: 'scrypt',
  };
}

/**
 * Constant-time password verification using crypto.timingSafeEqual.
 */
export function verifyPasswordScrypt(
  plainPassword: string,
  storedHash: string,
  storedSalt: string
): boolean {
  if (!plainPassword || !storedHash || !storedSalt) {
    return false;
  }

  const parts = storedHash.split('$');
  if (parts.length !== 5 || parts[0] !== 'scrypt') {
    return false;
  }

  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const expectedHex = parts[4];
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || !expectedHex) {
    return false;
  }

  try {
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    const derivedBuf = crypto.scryptSync(plainPassword, storedSalt, expectedBuf.length, {
      N,
      r,
      p,
      maxmem: 64 * 1024 * 1024,
    });
    if (derivedBuf.length !== expectedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(derivedBuf, expectedBuf);
  } catch {
    return false;
  }
}

/**
 * Generates a high-entropy one-time temporary password (12 characters, unambiguous).
 */
export function generateTemporaryPassword(length = 12): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#$%&*!';
  const all = upper + lower + digits + symbols;

  const pick = (charset: string) => {
    const idx = crypto.randomInt(0, charset.length);
    return charset[idx];
  };

  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < Math.max(10, length)) {
    chars.push(pick(all));
  }

  // Fisher-Yates shuffle using crypto.randomInt
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }

  return chars.join('');
}

export function validateStrongPassword(password: string): string | null {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (password.length > 128) {
    return 'Password must not exceed 128 characters.';
  }
  if (!/[A-Z]/.test(password)) {
    return 'Password must include at least one uppercase letter.';
  }
  if (!/[a-z]/.test(password)) {
    return 'Password must include at least one lowercase letter.';
  }
  if (!/[0-9]/.test(password)) {
    return 'Password must include at least one numeric digit.';
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    return 'Password must include at least one special character (e.g. @, #, $, !).';
  }
  return null;
}
