import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { JWT } from 'google-auth-library';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadGoogleCredentials, normalizePrivateKey } from '../src/helper/googleCredentials.js';

const pem = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString();
const EMAIL = 'bot@example-project.iam.gserviceaccount.com';

describe('normalizePrivateKey', () => {
  it('turns literal \\n escapes into real newlines', () => {
    const escaped = pem.trimEnd().replace(/\n/g, '\\n');
    expect(escaped).not.toContain('\n');
    expect(normalizePrivateKey(escaped)).toBe(pem);
  });

  it('leaves a multiline PEM as it is and strips wrapping quotes', () => {
    expect(normalizePrivateKey(pem)).toBe(pem);
    expect(normalizePrivateKey(`"${pem.trimEnd()}"`)).toBe(pem);
  });

  it('converts CRLF line endings', () => {
    expect(normalizePrivateKey(pem.replace(/\n/g, '\r\n'))).toBe(pem);
  });
});

describe('loadGoogleCredentials', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-bot-gcreds-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('prefers the env credentials over a client_secret.json on disk', async () => {
    fs.writeFileSync(
      path.join(dir, 'client_secret.json'),
      JSON.stringify({ client_email: 'file@x', private_key: pem }),
    );
    const loaded = await loadGoogleCredentials(
      { GOOGLE_SERVICE_ACCOUNT_EMAIL: EMAIL, GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: pem.replace(/\n/g, '\\n') },
      dir,
    );
    expect(loaded.source).toBe('env');
    expect(loaded.credentials).toEqual({ client_email: EMAIL, private_key: pem });
  });

  it('builds a JWT that can sign with the env key', async () => {
    const { credentials } = await loadGoogleCredentials(
      { GOOGLE_SERVICE_ACCOUNT_EMAIL: EMAIL, GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: pem.replace(/\n/g, '\\n') },
      dir,
    );
    const jwt = new JWT({ email: credentials.client_email, key: credentials.private_key, scopes: ['scope'] });
    expect(jwt.key).toBe(pem);
    // google-auth-library signs with Node crypto; a malformed PEM throws here.
    const { createSign } = await import('node:crypto');
    expect(() =>
      createSign('RSA-SHA256')
        .update('probe')
        .sign(jwt.key as string),
    ).not.toThrow();
  });

  it('refuses a key that is still dotenvx ciphertext', async () => {
    await expect(
      loadGoogleCredentials(
        { GOOGLE_SERVICE_ACCOUNT_EMAIL: EMAIL, GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: 'encrypted:abc' },
        dir,
      ),
    ).rejects.toThrow('still encrypted');
  });

  it('refuses an env key that is not a PEM without echoing it', async () => {
    const err = await loadGoogleCredentials(
      { GOOGLE_SERVICE_ACCOUNT_EMAIL: EMAIL, GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: 'super-secret-not-pem' },
      dir,
    ).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain('super-secret-not-pem');
  });

  it('falls back to client_secret.json in the working directory', async () => {
    fs.writeFileSync(path.join(dir, 'client_secret.json'), JSON.stringify({ client_email: EMAIL, private_key: pem }));
    const loaded = await loadGoogleCredentials({ GOOGLE_SERVICE_ACCOUNT_EMAIL: EMAIL }, dir);
    expect(loaded.source).toBe('file');
    expect(loaded.file).toBe(path.join(dir, 'client_secret.json'));
    expect(loaded.credentials.private_key).toBe(pem);
  });

  it('reads GOOGLE_SERVICE_ACCOUNT_FILE when set', async () => {
    fs.writeFileSync(path.join(dir, 'sa.json'), JSON.stringify({ client_email: EMAIL, private_key: pem }));
    const loaded = await loadGoogleCredentials({ GOOGLE_SERVICE_ACCOUNT_FILE: 'sa.json' }, dir);
    expect(loaded.source).toBe('file');
    expect(loaded.credentials.client_email).toBe(EMAIL);
  });

  it('names the missing env vars when neither env nor file is available', async () => {
    await expect(loadGoogleCredentials({ GOOGLE_SERVICE_ACCOUNT_EMAIL: EMAIL }, dir)).rejects.toThrow(
      /GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY not set, and .*client_secret\.json could not be read \(ENOENT\)/,
    );
  });

  it('rejects a file without client_email/private_key', async () => {
    fs.writeFileSync(path.join(dir, 'client_secret.json'), JSON.stringify({ type: 'service_account' }));
    await expect(loadGoogleCredentials({}, dir)).rejects.toThrow('missing client_email/private_key');
  });

  it('rejects a file that is not JSON', async () => {
    fs.writeFileSync(path.join(dir, 'client_secret.json'), 'nope');
    await expect(loadGoogleCredentials({}, dir)).rejects.toThrow('not valid JSON');
  });
});
