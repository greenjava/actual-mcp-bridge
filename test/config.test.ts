import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';

const baseEnv = {
  ACTUAL_SERVER_URL: 'https://actual.example.com/',
  ACTUAL_BUDGET_SYNC_ID: 'sync-id-123',
  ACTUAL_SESSION_TOKEN: 'token-123',
};

test('loadConfig builds config from required env', () => {
  const config = loadConfig({ ...baseEnv, ACTUAL_DATA_DIR: '/tmp/actual-cache' } as NodeJS.ProcessEnv);
  assert.equal(config.serverUrl, 'https://actual.example.com');
  assert.equal(config.sessionToken, 'token-123');
  assert.equal(config.password, undefined);
  assert.equal(config.budgetSyncId, 'sync-id-123');
  assert.equal(config.dataDir, '/tmp/actual-cache');
  assert.equal(config.readOnly, false);
});

test('loadConfig accepts ACTUAL_API_KEY alias and password fallback', () => {
  const withApiKey = loadConfig({
    ...baseEnv,
    ACTUAL_SESSION_TOKEN: '',
    ACTUAL_API_KEY: 'key-456',
  } as NodeJS.ProcessEnv);
  assert.equal(withApiKey.sessionToken, 'key-456');

  const withPassword = loadConfig({
    ...baseEnv,
    ACTUAL_SESSION_TOKEN: '',
    ACTUAL_PASSWORD: 'pw',
  } as NodeJS.ProcessEnv);
  assert.equal(withPassword.sessionToken, undefined);
  assert.equal(withPassword.password, 'pw');
});

test('loadConfig rejects missing or invalid values', () => {
  assert.throws(() => loadConfig({} as NodeJS.ProcessEnv), /ACTUAL_SERVER_URL/);
  assert.throws(
    () => loadConfig({ ...baseEnv, ACTUAL_SERVER_URL: 'not-a-url' } as NodeJS.ProcessEnv),
    /not a valid URL/,
  );
  assert.throws(
    () => loadConfig({ ...baseEnv, ACTUAL_BUDGET_SYNC_ID: '' } as NodeJS.ProcessEnv),
    /ACTUAL_BUDGET_SYNC_ID/,
  );
  assert.throws(
    () =>
      loadConfig({
        ACTUAL_SERVER_URL: 'https://actual.example.com',
        ACTUAL_BUDGET_SYNC_ID: 'id',
      } as NodeJS.ProcessEnv),
    /ACTUAL_SESSION_TOKEN/,
  );
  assert.throws(
    () => loadConfig({ ...baseEnv, ACTUAL_READ_ONLY: 'maybe' } as NodeJS.ProcessEnv),
    /Invalid boolean/,
  );
});

test('loadConfig parses readOnly and encryption password', () => {
  const config = loadConfig({
    ...baseEnv,
    ACTUAL_READ_ONLY: '1',
    ACTUAL_BUDGET_PASSWORD: 'secret',
  } as NodeJS.ProcessEnv);
  assert.equal(config.readOnly, true);
  assert.equal(config.budgetPassword, 'secret');
});
