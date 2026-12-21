import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';

const baseEnv = {
  ACTUAL_SERVER_URL: 'https://actual.example.com/',
  ACTUAL_BUDGET_SYNC_ID: 'sync-id-123',
  ACTUAL_SESSION_TOKEN: 'token-123',
};

test('loadConfig builds config from required env', () => {
  const config = loadConfig({ ...baseEnv, ACTUAL_DATA_DIR: '/tmp/actual-cache' });
  assert.equal(config.serverUrl, 'https://actual.example.com');
  assert.equal(config.sessionToken, 'token-123');
  assert.equal(config.password, undefined);
  assert.equal(config.budgetSyncId, 'sync-id-123');
  assert.equal(config.dataDir, '/tmp/actual-cache');
  assert.equal(config.dataDirExplicit, true);
  assert.equal(config.readOnly, false);
});

test('loadConfig accepts ACTUAL_API_KEY alias and password fallback', () => {
  const withApiKey = loadConfig({
    ...baseEnv,
    ACTUAL_SESSION_TOKEN: '',
    ACTUAL_API_KEY: 'key-456',
  });
  assert.equal(withApiKey.sessionToken, 'key-456');

  const withPassword = loadConfig({
    ...baseEnv,
    ACTUAL_SESSION_TOKEN: '',
    ACTUAL_PASSWORD: 'pw',
  });
  assert.equal(withPassword.sessionToken, undefined);
  assert.equal(withPassword.password, 'pw');
});

test('loadConfig rejects missing or invalid values', () => {
  assert.throws(() => loadConfig({}), /ACTUAL_SERVER_URL/);
  assert.throws(
    () => loadConfig({ ...baseEnv, ACTUAL_SERVER_URL: 'not-a-url' }),
    /not a valid URL/,
  );
  assert.throws(
    () => loadConfig({ ...baseEnv, ACTUAL_BUDGET_SYNC_ID: '' }),
    /ACTUAL_BUDGET_SYNC_ID/,
  );
  assert.throws(
    () =>
      loadConfig({
        ACTUAL_SERVER_URL: 'https://actual.example.com',
        ACTUAL_BUDGET_SYNC_ID: 'id',
      }),
    /ACTUAL_SESSION_TOKEN/,
  );
  assert.throws(
    () => loadConfig({ ...baseEnv, ACTUAL_READ_ONLY: 'maybe' }),
    /Invalid boolean/,
  );
});

test('loadConfig parses optional import dir and payee ignore words', () => {
  const config = loadConfig({
    ...baseEnv,
    ACTUAL_IMPORT_DIR: '/tmp/imports',
    ACTUAL_PAYEE_IGNORE_WORDS: 'card number, carte numero',
  });
  assert.equal(config.importDir, '/tmp/imports');
  assert.deepEqual(config.payeeIgnoreWords, ['card number', 'carte numero']);
});

test('loadConfig parses readOnly and encryption password', () => {
  const config = loadConfig({
    ...baseEnv,
    ACTUAL_READ_ONLY: '1',
    ACTUAL_BUDGET_PASSWORD: 'secret',
  });
  assert.equal(config.readOnly, true);
  assert.equal(config.budgetPassword, 'secret');
});
