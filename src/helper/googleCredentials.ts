import fs from 'node:fs/promises';
import path from 'node:path';

export interface ServiceAccountCredentials {
  client_email: string;
  private_key: string;
}

export type GoogleCredentialsSource = 'env' | 'file';

export interface LoadedGoogleCredentials {
  credentials: ServiceAccountCredentials;
  source: GoogleCredentialsSource;
  /** File path when `source` is `file`. */
  file?: string;
}

const PEM_MARKER = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;

/**
 * Env values often carry the PEM with literal `\n` escapes (one line). Turn them back into real
 * newlines so OpenSSL can parse the key. Values that already hold real newlines pass through.
 */
export function normalizePrivateKey(raw: string): string {
  let key = raw.trim();
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1);
  }
  key = key.replace(/\\r\\n|\\n/g, '\n').replace(/\r\n/g, '\n');
  return key.endsWith('\n') ? key : `${key}\n`;
}

function assertPem(key: string, origin: string): void {
  if (!PEM_MARKER.test(key)) {
    throw new Error(`Google service account private key from ${origin} is not a PEM private key`);
  }
}

/**
 * Service account credentials for the Sheets client.
 *
 * 1. `GOOGLE_SERVICE_ACCOUNT_EMAIL` + `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` (the deployed setup:
 *    email in `.env.config`, key in the encrypted `.env.<env>`).
 * 2. Otherwise a service account JSON file: `GOOGLE_SERVICE_ACCOUNT_FILE`, or `client_secret.json`
 *    in the working directory (self-hosting fallback).
 *
 * Never logs or returns the key in an error message.
 */
export async function loadGoogleCredentials(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): Promise<LoadedGoogleCredentials> {
  const email = env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim() ?? '';
  const rawKey = env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY ?? '';

  if (email && rawKey.trim()) {
    if (rawKey.trim().startsWith('encrypted:')) {
      throw new Error(
        'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY is still encrypted: the DOTENV_PRIVATE_KEY_* for this environment is missing',
      );
    }
    const privateKey = normalizePrivateKey(rawKey);
    assertPem(privateKey, 'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY');
    return { credentials: { client_email: email, private_key: privateKey }, source: 'env' };
  }

  const configuredFile = env.GOOGLE_SERVICE_ACCOUNT_FILE?.trim();
  const file = path.resolve(cwd, configuredFile || 'client_secret.json');
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (error) {
    const missing = [
      !email && 'GOOGLE_SERVICE_ACCOUNT_EMAIL',
      !rawKey.trim() && 'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY',
    ].filter(Boolean);
    throw new Error(
      `No Google credentials: ${missing.join(' and ')} not set, and ${file} could not be read (${
        (error as NodeJS.ErrnoException)?.code ??
        (error instanceof Error ? error.message : String(error))
      })`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid Google credentials file at ${file}: not valid JSON`);
  }
  const clientEmail = (parsed as { client_email?: unknown })?.client_email;
  const privateKey = (parsed as { private_key?: unknown })?.private_key;
  if (typeof clientEmail !== 'string' || typeof privateKey !== 'string') {
    throw new Error(`Invalid Google credentials file at ${file}: missing client_email/private_key`);
  }
  const normalized = normalizePrivateKey(privateKey);
  assertPem(normalized, file);
  return {
    credentials: { client_email: clientEmail, private_key: normalized },
    source: 'file',
    file,
  };
}
