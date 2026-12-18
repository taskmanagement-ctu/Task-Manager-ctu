import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

/**
 * Derives a consistent 32-byte encryption key from environment secrets.
 */
function getVaultKey(): Buffer | null {
  const secret = process.env.CREDENTIAL_VAULT_SECRET || process.env.JWT_SECRET;
  if (!secret) return null;
  return crypto.createHash('sha256').update(`ct-vault:${secret}`).digest();
}

/**
 * Encrypts a plaintext password using AES-256-GCM so only the
 * dedicated Primary Super Admin (10001) privacy endpoint can decrypt it.
 */
export function encryptCredential(plaintext: string): string | null {
  if (!plaintext) return null;
  const key = getVaultKey();
  if (!key) return null;

  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts a stored AES-256-GCM credential payload.
 * Returns null if missing, malformed, or key mismatch.
 */
export function decryptCredential(payload?: string | null): string | null {
  if (!payload || typeof payload !== 'string') return null;
  const key = getVaultKey();
  if (!key) return null;

  const parts = payload.split(':');
  if (parts.length !== 3) return null;

  try {
    const [ivHex, authTagHex, encryptedHex] = parts;
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    const encrypted = Buffer.from(encryptedHex, 'hex');

    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}
