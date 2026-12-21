import { homedir } from 'node:os';
import { join } from 'node:path';

export type Config = {
  serverUrl: string;
  sessionToken?: string;
  password?: string;
  budgetSyncId: string;
  budgetPassword?: string;
  dataDir: string;
  dataDirExplicit: boolean;
  readOnly: boolean;
  importDir?: string;
  payeeIgnoreWords?: string[];
};

function parseBoolean(value: string | undefined, defaultValue = false): boolean {
  if (value == null || value.trim() === '') return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  throw new Error(`Invalid boolean value: ${value}`);
}

function defaultDataDir(): string {
  const xdgDataHome = process.env.XDG_DATA_HOME;
  if (xdgDataHome && xdgDataHome.trim() !== '') {
    return join(xdgDataHome, 'actual-mcp-bridge');
  }
  return join(homedir(), '.local', 'share', 'actual-mcp-bridge');
}

function parseList(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  const items = value
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function optional(value: string | undefined): string | undefined {
  if (value == null) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const serverUrl = optional(env.ACTUAL_SERVER_URL);
  if (!serverUrl) {
    throw new Error('ACTUAL_SERVER_URL is required (e.g. https://actual.example.com)');
  }

  try {
    const url = new URL(serverUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('unsupported protocol');
    }
  } catch {
    throw new Error(`ACTUAL_SERVER_URL is not a valid URL: ${serverUrl}`);
  }

  const budgetSyncId = optional(env.ACTUAL_BUDGET_SYNC_ID);
  if (!budgetSyncId) {
    throw new Error('ACTUAL_BUDGET_SYNC_ID is required (Actual -> Settings -> Sync ID)');
  }

  // ACTUAL_API_KEY is accepted as a convenience alias for ACTUAL_SESSION_TOKEN.
  const sessionToken = optional(env.ACTUAL_SESSION_TOKEN) ?? optional(env.ACTUAL_API_KEY);
  const password = optional(env.ACTUAL_PASSWORD);
  if (!sessionToken && !password) {
    throw new Error(
      'ACTUAL_SESSION_TOKEN (API key or OIDC session token) or ACTUAL_PASSWORD is required',
    );
  }

  const explicitDataDir = optional(env.ACTUAL_DATA_DIR);
  return {
    serverUrl: serverUrl.replace(/\/+$/, ''),
    sessionToken,
    password: sessionToken ? undefined : password,
    budgetSyncId,
    budgetPassword: optional(env.ACTUAL_BUDGET_PASSWORD ?? env.ACTUAL_ENCRYPTION_PASSWORD),
    dataDir: explicitDataDir ?? defaultDataDir(),
    dataDirExplicit: explicitDataDir !== undefined,
    readOnly: parseBoolean(env.ACTUAL_READ_ONLY, false),
    importDir: optional(env.ACTUAL_IMPORT_DIR),
    payeeIgnoreWords: parseList(env.ACTUAL_PAYEE_IGNORE_WORDS),
  };
}
