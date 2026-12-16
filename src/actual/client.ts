import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as api from '@actual-app/api';
import type {
  APIAccountEntity,
  APICategoryEntity,
  APICategoryGroupEntity,
  APIPayeeEntity,
  APIScheduleEntity,
  APITagEntity,
} from '@actual-app/api/models';
import type { Config } from '../config.js';
import {
  buildLookupContext,
  flattenTransactions,
  type FlatTransaction,
  type LookupContext,
  type TransactableTransaction,
} from './format.js';

export type LocalTransaction = TransactableTransaction;

export type ContextData = LookupContext & {
  rawAccounts: APIAccountEntity[];
  rawCategories: APICategoryEntity[];
  rawCategoryGroups: APICategoryGroupEntity[];
  rawPayees: APIPayeeEntity[];
  rawTags: APITagEntity[];
};

export class ActualClient {
  private ready?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  private initialized = false;
  private shuttingDown = false;
  private readonly dataDir: string;

  constructor(private readonly config: Config) {
    // MCP clients can start several server processes concurrently (one per
    // workspace/session). Sharing one budget cache would corrupt the SQLite
    // sync state, so use an isolated directory per process unless the user
    // explicitly configured ACTUAL_DATA_DIR.
    this.dataDir = config.dataDirExplicit
      ? config.dataDir
      : join(config.dataDir, `instance-${process.pid}-${randomUUID()}`);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async ensureReady(): Promise<void> {
    if (!this.ready) {
      this.ready = this.initialize().catch(error => {
        this.ready = undefined;
        throw error;
      });
    }
    await this.ready;
  }

  private async initialize(): Promise<void> {
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(this.dataDir, 0o700);
    } catch {
      // Best effort: the directory may live on a filesystem without POSIX modes.
    }

    if (this.config.sessionToken) {
      await api.init({
        dataDir: this.dataDir,
        serverURL: this.config.serverUrl,
        sessionToken: this.config.sessionToken,
      });
    } else if (this.config.password) {
      await api.init({
        dataDir: this.dataDir,
        serverURL: this.config.serverUrl,
        password: this.config.password,
      });
    } else {
      throw new Error('No Actual credentials configured');
    }

    await api.downloadBudget(
      this.config.budgetSyncId,
      this.config.budgetPassword ? { password: this.config.budgetPassword } : undefined,
    );
    this.initialized = true;
  }

  async runRead<T>(fn: (apiModule: typeof api) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      await this.ensureReady();
      try {
        await api.sync();
      } catch (error) {
        // Reads can still use the local cache; writes below require a successful sync.
        console.error(
          `[actual-mcp-bridge] warning: sync before read failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return fn(api);
    });
  }

  async runWrite<T>(fn: (apiModule: typeof api) => Promise<T>): Promise<T> {
    if (this.config.readOnly) {
      throw new Error('This server is running in read-only mode (ACTUAL_READ_ONLY=1)');
    }
    return this.enqueue(async () => {
      await this.ensureReady();
      await api.sync();
      const result = await fn(api);
      try {
        await api.sync();
      } catch (error) {
        throw new Error(
          `Change applied locally but sync after write failed: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      return result;
    });
  }

  async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    await this.enqueue(async () => {
      if (!this.initialized) return;
      try {
        await api.shutdown();
      } catch {
        // Ignore shutdown errors.
      }
      if (!this.config.dataDirExplicit) {
        try {
          rmSync(this.dataDir, { recursive: true, force: true });
        } catch {
          // Ignore cleanup errors.
        }
      }
      this.initialized = false;
      this.ready = undefined;
    });
  }

  private async fetchContextInternal(): Promise<ContextData> {
    const [accounts, categoryGroups, categories, payees, tags] = await Promise.all([
      api.getAccounts(),
      api.getCategoryGroups(),
      api.getCategories(),
      api.getPayees(),
      api.getTags(),
    ]);
    const lookup = buildLookupContext(accounts, categories, categoryGroups, payees, tags);
    return {
      ...lookup,
      rawAccounts: accounts,
      rawCategories: categories,
      rawCategoryGroups: categoryGroups,
      rawPayees: payees,
      rawTags: tags,
    };
  }

  async getContext(): Promise<ContextData> {
    return this.runRead(async () => this.fetchContextInternal());
  }

  async getAllTransactions(context?: LookupContext): Promise<{
    transactions: FlatTransaction[];
    context: LookupContext;
  }> {
    return this.runRead(async () => {
      const resolvedContext = context ?? (await this.fetchContextInternal());
      const all: FlatTransaction[] = [];
      for (const account of resolvedContext.accounts) {
        const transactions = (await api.getTransactions(
          account.id,
          '1900-01-01',
          '9999-12-31',
        )) as unknown as LocalTransaction[];
        all.push(...flattenTransactions(transactions, account.id));
      }
      all.sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : b.date.localeCompare(a.date)));
      return { transactions: all, context: resolvedContext };
    });
  }

  async withContextAndTransactions<T>(
    fn: (context: ContextData, transactions: FlatTransaction[]) => Promise<T> | T,
  ): Promise<T> {
    return this.runRead(async () => {
      const context = await this.fetchContextInternal();
      const all: FlatTransaction[] = [];
      for (const account of context.accounts) {
        const transactions = (await api.getTransactions(
          account.id,
          '1900-01-01',
          '9999-12-31',
        )) as unknown as LocalTransaction[];
        all.push(...flattenTransactions(transactions, account.id));
      }
      all.sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : b.date.localeCompare(a.date)));
      return fn(context, all);
    });
  }
}

function normalizeName(value: string): string {
  return value.trim().toLowerCase();
}

function suggest(names: string[], ref: string): string {
  const lower = normalizeName(ref);
  const matches = names.filter(name => normalizeName(name).includes(lower)).slice(0, 5);
  return matches.length > 0 ? ` Did you mean: ${matches.join(', ')}?` : '';
}

export function resolveAccount(
  ref: string,
  accounts: Pick<APIAccountEntity, 'id' | 'name'>[],
  kind = 'account',
): APIAccountEntity {
  const byId = accounts.find(a => a.id === ref);
  if (byId) return byId;
  const lower = normalizeName(ref);
  const matches = accounts.filter(a => normalizeName(a.name) === lower);
  if (matches.length === 1) return matches[0] as APIAccountEntity;
  if (matches.length > 1) {
    throw new Error(`Ambiguous ${kind} "${ref}": ${matches.map(m => m.name).join(', ')}`);
  }
  throw new Error(
    `Unknown ${kind} "${ref}". Available: ${accounts.map(a => a.name).join(', ')}.${suggest(accounts.map(a => a.name), ref)}`,
  );
}

export function resolveCategory(
  ref: string,
  categories: Pick<APICategoryEntity, 'id' | 'name'>[],
): APICategoryEntity {
  const byId = categories.find(c => c.id === ref);
  if (byId) return byId as APICategoryEntity;
  const lower = normalizeName(ref);
  const matches = categories.filter(c => normalizeName(c.name) === lower);
  if (matches.length === 1) return matches[0] as APICategoryEntity;
  if (matches.length > 1) {
    throw new Error(`Ambiguous category "${ref}": ${matches.map(m => m.name).join(', ')}`);
  }
  throw new Error(
    `Unknown category "${ref}".${suggest(categories.map(c => c.name), ref)}`,
  );
}

export function resolveCategoryGroup(
  ref: string,
  groups: Pick<APICategoryGroupEntity, 'id' | 'name'>[],
): APICategoryGroupEntity {
  const byId = groups.find(g => g.id === ref);
  if (byId) return byId;
  const lower = normalizeName(ref);
  const matches = groups.filter(g => normalizeName(g.name) === lower);
  if (matches.length === 1) return matches[0] as APICategoryGroupEntity;
  if (matches.length > 1) {
    throw new Error(`Ambiguous category group "${ref}": ${matches.map(m => m.name).join(', ')}`);
  }
  throw new Error(`Unknown category group "${ref}".${suggest(groups.map(g => g.name), ref)}`);
}

export function resolvePayee(
  ref: string,
  payees: Pick<APIPayeeEntity, 'id' | 'name'>[],
): APIPayeeEntity {
  const byId = payees.find(p => p.id === ref);
  if (byId) return byId;
  const lower = normalizeName(ref);
  const matches = payees.filter(p => normalizeName(p.name) === lower);
  if (matches.length === 1) return matches[0] as APIPayeeEntity;
  if (matches.length > 1) {
    throw new Error(`Ambiguous payee "${ref}": ${matches.map(m => m.name).join(', ')}`);
  }
  throw new Error(`Unknown payee "${ref}".${suggest(payees.map(p => p.name), ref)}`);
}

export function resolveTag(ref: string, tags: Pick<APITagEntity, 'id' | 'tag'>[]): APITagEntity {
  const normalized = ref.replace(/^#+/, '');
  const byId = tags.find(t => t.id === ref);
  if (byId) return byId;
  const matches = tags.filter(t => t.tag === normalized);
  if (matches.length === 1) return matches[0] as APITagEntity;
  throw new Error(
    `Unknown managed tag "${ref}". Known tags: ${tags.map(t => t.tag).join(', ') || '(none)'}.${suggest(tags.map(t => t.tag), normalized)}`,
  );
}

export function resolveSchedule(
  ref: string,
  schedules: APIScheduleEntity[],
): APIScheduleEntity {
  const byId = schedules.find(s => s.id === ref);
  if (byId) return byId;
  const lower = normalizeName(ref);
  const matches = schedules.filter(s => s.name && normalizeName(s.name) === lower);
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new Error(`Ambiguous schedule "${ref}": ${matches.map(m => m.name).join(', ')}`);
  }
  throw new Error(
    `Unknown schedule "${ref}". Available: ${schedules.map(s => s.name ?? s.id).join(', ') || '(none)'}.${suggest(schedules.map(s => s.name ?? ''), ref)}`,
  );
}
