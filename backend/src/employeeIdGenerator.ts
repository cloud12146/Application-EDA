const GR_CODE_PATTERN = /^GR-[A-Z]{2}-(\d+)$/;
const USERNAME_PATTERN = /^[A-Z][A-Z0-9._-]{1,29}@GR\d{3,}$/i;

/**
 * Extracts strict XX initials: first letter of first name + first letter of last name.
 * Example: "Manish Sharma" -> "MS", "Deepak Kushwah" -> "DK".
 */
export function extractCompanyInitials(fullName: string): string {
  const words = fullName
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[^a-zA-Z]/g, ''))
    .filter((w) => w.length > 0);

  if (words.length === 0) {
    throw new Error('Full name must contain alphabetical characters to generate employee ID.');
  }

  if (words.length === 1) {
    const single = words[0].toUpperCase();
    return single.length >= 2 ? single.slice(0, 2) : `${single[0]}${single[0]}`;
  }

  const first = words[0][0].toUpperCase();
  const last = words[words.length - 1][0].toUpperCase();
  return `${first}${last}`;
}

/**
 * Formats permanent company-wide ID: GR-XX-NNN (minimum 3-digit zero-padded sequence).
 */
export function formatPermanentEmployeeCode(initials: string, sequenceNumber: number): string {
  const cleanInitials = initials.toUpperCase().replace(/[^A-Z]/g, '');
  if (cleanInitials.length !== 2) {
    throw new Error(`Invalid employee initials "${initials}". Expected 2 uppercase letters.`);
  }
  if (!Number.isInteger(sequenceNumber) || sequenceNumber < 1) {
    throw new Error(`Invalid employee sequence number: ${sequenceNumber}`);
  }
  const padded = String(sequenceNumber).padStart(3, '0');
  return `GR-${cleanInitials}-${padded}`;
}

/**
 * Generates strict company login username in the format NAME@GRNNN.
 * Examples: ("Manish Sharma", 1) -> "MANISH@GR001", ("Deepak Kushwah", 2) -> "DEEPAK@GR002".
 */
export function generateCompanyUsername(fullName: string, sequenceNumber: number): string {
  if (!Number.isInteger(sequenceNumber) || sequenceNumber < 1) {
    throw new Error(`Invalid employee sequence number: ${sequenceNumber}`);
  }
  const words = fullName
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[^a-zA-Z0-9]/g, ''))
    .filter((w) => w.length > 0);

  if (words.length === 0) {
    throw new Error('Full name must contain alphabetical characters to generate username.');
  }

  let base = words[0].toUpperCase().slice(0, 24);
  if (base.length < 2) {
    const second = (words[1] || base).toUpperCase();
    base = `${base}${second}`.slice(0, 24);
  }
  if (!/^[A-Z]/.test(base)) {
    base = `E${base}`.slice(0, 24);
  }
  if (base.length < 2) {
    base = `${base}X`;
  }

  const padded = String(sequenceNumber).padStart(3, '0');
  return `${base}@GR${padded}`;
}

/**
 * Generates executive Super Admin username (`NAME@GR000`) so initial Super Admin
 * provisioning never consumes or collides with reserved sequential IDs (001, 002...).
 */
export function generateSuperAdminUsername(fullName: string): string {
  const words = fullName
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[^a-zA-Z0-9]/g, ''))
    .filter((w) => w.length > 0);

  if (words.length === 0) {
    throw new Error('Full name must contain alphabetical characters to generate username.');
  }

  let base = words[0].toUpperCase().slice(0, 24);
  if (base.length < 2) {
    const second = (words[1] || base).toUpperCase();
    base = `${base}${second}`.slice(0, 24);
  }
  if (!/^[A-Z]/.test(base)) {
    base = `E${base}`.slice(0, 24);
  }
  if (base.length < 2) {
    base = `${base}X`;
  }

  return `${base}@GR000`;
}

/**
 * Parses sequence integer from GR-XX-NNN codes while ignoring legacy non-GR codes like GLC-001.
 */
export function parseGrSequenceNumber(employeeCode?: string | null): number | null {
  if (!employeeCode || typeof employeeCode !== 'string') return null;
  const match = employeeCode.trim().toUpperCase().match(GR_CODE_PATTERN);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function normalizeCompanyUsername(rawUsername: string): {
  displayUsername: string;
  normalizedKey: string;
} {
  const trimmed = (rawUsername || '').trim();
  if (!USERNAME_PATTERN.test(trimmed)) {
    throw new Error(
      'Username must follow company format NAME@GRNNN (for example MANISH@GR001).'
    );
  }
  const displayUsername = trimmed.toUpperCase();
  const normalizedKey = trimmed.toLowerCase();
  return { displayUsername, normalizedKey };
}

export function usernameToDocKey(normalizedUsername: string): string {
  return normalizedUsername.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
}

export function usernameToInternalEmail(normalizedUsername: string): string {
  const safeLocal = normalizedUsername.toLowerCase().replace(/[^a-z0-9._-]/g, '_');
  return `${safeLocal}@internal.glacetor.local`;
}
