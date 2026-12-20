import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import * as api from '@actual-app/api';
import {
  resolveAccount,
  resolveCategory,
  resolvePayee,
  type ActualClient,
} from '../actual/client.js';
import {
  amountToCents,
  centsToAmount,
  formatBudgetMonth,
  formatTransaction,
  startOfMonthsAgo,
  today,
  type FlatTransaction,
} from '../actual/format.js';
import { parseTags } from '../actual/tags.js';
import {
  assertOptionalDate,
  jsonResult,
  monthString,
  runTool,
 
} from './shared.js';

function inDateRange(transaction: FlatTransaction, start?: string, end?: string): boolean {
  if (start && transaction.date < start) return false;
  if (end && transaction.date > end) return false;
  return true;
}

function findTransactionsIndex(
  accounts: { id: string }[],
  transactionsByAccount: Map<string, Awaited<ReturnType<typeof api.getTransactions>>>,
  ids: string[],
): Map<string, { accountId: string; notes: string }> {
  const index = new Map<string, { accountId: string; notes: string }>();
  for (const account of accounts) {
    const transactions = transactionsByAccount.get(account.id) ?? [];
    const stack = [...transactions];
    while (stack.length > 0) {
      const transaction = stack.pop()!;
      index.set(transaction.id, {
        accountId: account.id,
        notes: transaction.notes ?? '',
      });
      if (transaction.subtransactions) stack.push(...transaction.subtransactions);
    }
  }
  const missing = ids.filter(id => !index.has(id));
  if (missing.length > 0) {
    throw new Error(`Unknown transaction id(s): ${missing.join(', ')}`);
  }
  return index;
}

export function registerTransactionTools(
  server: McpServer,
  client: ActualClient,
  readOnly = false,
): void {
  server.registerTool(
    'search_transactions',
    {
      title: 'Search transactions',
      description:
        'Search budget transactions with filters (account, dates, payee, category, tag, amount, uncategorized). Returns normalized transactions with names, IDs, tags and decimal amounts.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        account: z.string().optional().describe('Account name or id'),
        start_date: z.string().optional().describe('Start date YYYY-MM-DD (inclusive)'),
        end_date: z.string().optional().describe('End date YYYY-MM-DD (inclusive)'),
        payee: z.string().optional().describe('Payee name or id'),
        category: z.string().optional().describe('Category name or id'),
        tag: z.string().optional().describe('Tag name (with or without #) present in notes'),
        min_amount: z.number().optional().describe('Minimum signed amount in currency units'),
        max_amount: z.number().optional().describe('Maximum signed amount in currency units'),
        uncategorized: z.boolean().optional().describe('Only transactions without a category'),
        limit: z.number().int().min(1).max(500).optional().describe('Max rows (default 100)'),
      },
    },
    async (args) =>
      runTool(async () => {
        const startDate = assertOptionalDate(args.start_date, 'start_date');
        const endDate = assertOptionalDate(args.end_date, 'end_date');
        if (startDate && endDate && startDate > endDate) {
          throw new Error('start_date must be before or equal to end_date');
        }
        const limit = args.limit ?? 100;

        const result = await client.withContextAndTransactions((context, transactions) => {
          let accountId: string | undefined;
          if (args.account) accountId = resolveAccount(args.account, context.accounts).id;
          let categoryId: string | undefined;
          if (args.category) categoryId = resolveCategory(args.category, context.categories).id;
          let allowedPayeeIds: Set<string> | undefined;
          if (args.payee) {
            const exact = context.payees.find(
              p =>
                p.id === args.payee ||
                p.name.trim().toLowerCase() === args.payee!.trim().toLowerCase(),
            );
            if (exact) {
              allowedPayeeIds = new Set([exact.id]);
            } else {
              const partial = context.payees.filter(p =>
                p.name.toLowerCase().includes(args.payee!.trim().toLowerCase()),
              );
              if (partial.length === 0) {
                throw new Error(
                  `Unknown payee "${args.payee}". Available: ${context.payees.map(p => p.name).join(', ')}`,
                );
              }
              allowedPayeeIds = new Set(partial.map(p => p.id));
            }
          }
          const tag = args.tag?.replace(/^#+/, '');

          const filtered = transactions.filter(transaction => {
            if (accountId && transaction.account !== accountId) return false;
            if (!inDateRange(transaction, startDate, endDate)) return false;
            if (
              allowedPayeeIds &&
              (!transaction.payee || !allowedPayeeIds.has(transaction.payee))
            ) {
              return false;
            }
            if (categoryId && transaction.category !== categoryId) return false;
            if (args.uncategorized && transaction.category) return false;
            if (tag && !parseTags(transaction.notes).includes(tag)) return false;
            const amount = centsToAmount(transaction.amount);
            if (args.min_amount !== undefined && amount < args.min_amount) return false;
            if (args.max_amount !== undefined && amount > args.max_amount) return false;
            return true;
          });

          return {
            total_matched: filtered.length,
            returned: Math.min(filtered.length, limit),
            truncated: filtered.length > limit,
            transactions: filtered
              .slice(0, limit)
              .map(transaction => formatTransaction(transaction, context)),
          };
        });
        return jsonResult(result);
      }),
  );

  if (!readOnly) {
  server.registerTool(
    'update_transaction',
    {
      title: 'Update a transaction',
      description:
        'Update fields on one transaction (category, payee, notes, cleared, amount, date). Use apply_tags to modify tags without overwriting notes.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        transaction_id: z.string().min(1),
        category: z.string().nullable().optional().describe('Category name/id, or null to clear'),
        payee: z.string().nullable().optional().describe('Payee name/id, or null to clear'),
        notes: z.string().nullable().optional(),
        cleared: z.boolean().optional(),
        amount: z.number().optional().describe('Signed amount in currency units'),
        date: z.string().optional().describe('YYYY-MM-DD'),
      },
    },
    async (args) =>
      runTool(async () => {
        const date = assertOptionalDate(args.date, 'date');
        const fields: Record<string, unknown> = {};
        let resolved: Record<string, unknown> = {};
        return jsonResult(
          await client.runWrite(async () => {
            const [accounts, categories, payees] = await Promise.all([
              api.getAccounts(),
              api.getCategories(),
              api.getPayees(),
            ]);
            if (args.category !== undefined) {
              if (args.category === null) {
                fields.category = null;
              } else {
                const category = resolveCategory(args.category, categories);
                fields.category = category.id;
                resolved.category = category.name;
              }
            }
            if (args.payee !== undefined) {
              if (args.payee === null) {
                fields.payee = null;
              } else {
                const payee = resolvePayee(args.payee, payees);
                fields.payee = payee.id;
                resolved.payee = payee.name;
              }
            }
            if (args.notes !== undefined) fields.notes = args.notes ?? '';
            if (args.cleared !== undefined) fields.cleared = args.cleared;
            if (args.amount !== undefined) {
              fields.amount = amountToCents(args.amount);
              resolved.amount = args.amount;
            }
            if (date !== undefined) fields.date = date;

            if (Object.keys(fields).length === 0) {
              throw new Error('No fields to update');
            }
            // Ensure the transaction exists (fetch all accounts).
            const all = await Promise.all(
              accounts.map(account =>
                api.getTransactions(account.id, '1900-01-01', '9999-12-31'),
              ),
            );
            const exists = all.some(list =>
              list.some(transaction => {
                if (transaction.id === args.transaction_id) return true;
                return (transaction.subtransactions ?? []).some(
                  child => child.id === args.transaction_id,
                );
              }),
            );
            if (!exists) {
              throw new Error(`Unknown transaction id "${args.transaction_id}"`);
            }

            await api.updateTransaction(args.transaction_id, fields);
            return {
              updated: true,
              id: args.transaction_id,
              ...resolved,
              ...(date !== undefined ? { date } : {}),
              ...(args.notes !== undefined ? { notes: args.notes ?? '' } : {}),
              ...(args.cleared !== undefined ? { cleared: args.cleared } : {}),
            };
          }),
        );
      }),
  );

  server.registerTool(
    'bulk_update_transactions',
    {
      title: 'Bulk update transaction fields',
      description:
        'Update category, payee and/or cleared flag on up to 200 transactions by ID in one operation.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        transaction_ids: z.array(z.string().min(1)).min(1).max(200),
        category: z.string().optional().describe('Category name or id'),
        payee: z.string().optional().describe('Payee name or id'),
        cleared: z.boolean().optional(),
      },
    },
    async (args) =>
      runTool(async () => {
        if (
          args.category === undefined &&
          args.payee === undefined &&
          args.cleared === undefined
        ) {
          throw new Error('Provide at least one of category, payee or cleared');
        }
        const result = await client.runWrite(async () => {
          const [accounts, categories, payees] = await Promise.all([
            api.getAccounts(),
            api.getCategories(),
            api.getPayees(),
          ]);
          const fields: Record<string, unknown> = {};
          if (args.category !== undefined) {
            fields.category = resolveCategory(args.category, categories).id;
          }
          if (args.payee !== undefined) {
            fields.payee = resolvePayee(args.payee, payees).id;
          }
          if (args.cleared !== undefined) fields.cleared = args.cleared;

          const ids = [...new Set(args.transaction_ids)];
          const transactionsByAccount = new Map<
            string,
            Awaited<ReturnType<typeof api.getTransactions>>
          >();
          for (const account of accounts) {
            transactionsByAccount.set(
              account.id,
              await api.getTransactions(account.id, '1900-01-01', '9999-12-31'),
            );
          }
          findTransactionsIndex(accounts, transactionsByAccount, ids);
          for (const id of ids) {
            await api.updateTransaction(id, fields);
          }
          return { updated: ids.length, transaction_ids: ids, changes: fields };
        });
        return jsonResult(result);
      }),
  );
  }

  server.registerTool(
    'summarize_spending',
    {
      title: 'Summarize transactions',
      description:
        'Aggregate transactions by category, payee, account, month or tag over a date range. By default excludes income and transfers; amounts are signed decimal currency units.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        start_date: z.string().optional().describe('Start YYYY-MM-DD (default Jan 1 of current year)'),
        end_date: z.string().optional().describe('End YYYY-MM-DD (default today)'),
        group_by: z.enum(['category', 'payee', 'account', 'month', 'tag']).optional(),
        account: z.string().optional(),
        category: z.string().optional(),
        tag: z.string().optional(),
        include_income: z.boolean().optional().describe('Include positive (income) transactions'),
        include_transfers: z.boolean().optional().describe('Include internal transfers (default false)'),
      },
    },
    async (args) =>
      runTool(async () => {
        const endDate = assertOptionalDate(args.end_date, 'end_date') ?? today();
        const startDate =
          assertOptionalDate(args.start_date, 'start_date') ??
          `${new Date().getFullYear()}-01-01`;
        if (startDate > endDate) throw new Error('start_date must be before or equal to end_date');
        const groupBy = args.group_by ?? 'category';

        const result = await client.withContextAndTransactions((context, transactions) => {
          const accountId = args.account
            ? resolveAccount(args.account, context.accounts).id
            : undefined;
          const categoryId = args.category
            ? resolveCategory(args.category, context.categories).id
            : undefined;
          const tag = args.tag?.replace(/^#+/, '');

          const filtered = transactions.filter(transaction => {
            if (!inDateRange(transaction, startDate, endDate)) return false;
            if (accountId && transaction.account !== accountId) return false;
            if (categoryId && transaction.category !== categoryId) return false;
            if (tag && !parseTags(transaction.notes).includes(tag)) return false;
            if (!args.include_transfers && transaction.payee && context.transferPayeeIds.has(transaction.payee)) {
              return false;
            }
            if (!args.include_income && transaction.amount >= 0) return false;
            return true;
          });

          const groups = new Map<string, { count: number; total: number }>();
          const add = (key: string, amount: number) => {
            const current = groups.get(key) ?? { count: 0, total: 0 };
            current.count += 1;
            current.total += amount;
            groups.set(key, current);
          };

          for (const transaction of filtered) {
            const amount = centsToAmount(transaction.amount);
            if (groupBy === 'tag') {
              const tags = parseTags(transaction.notes);
              if (tags.length === 0) add('(untagged)', amount);
              else for (const t of tags) add(`#${t}`, amount);
            } else if (groupBy === 'category') {
              add(
                transaction.category
                  ? (context.categoryNames.get(transaction.category) ?? transaction.category)
                  : '(uncategorized)',
                amount,
              );
            } else if (groupBy === 'payee') {
              add(
                transaction.payee
                  ? (context.payeeNames.get(transaction.payee) ?? transaction.payee)
                  : '(no payee)',
                amount,
              );
            } else if (groupBy === 'account') {
              add(context.accountNames.get(transaction.account) ?? transaction.account, amount);
            } else {
              add(transaction.date.slice(0, 7), amount);
            }
          }

          const grouped = [...groups.entries()]
            .map(([key, value]) => ({
              key,
              count: value.count,
              total: Math.round(value.total * 100) / 100,
            }))
            .toSorted((a, b) => Math.abs(b.total) - Math.abs(a.total));

          return {
            start_date: startDate,
            end_date: endDate,
            group_by: groupBy,
            include_income: Boolean(args.include_income),
            include_transfers: Boolean(args.include_transfers),
            transaction_count: filtered.length,
            total:
              Math.round(
                filtered.reduce((sum, t) => sum + centsToAmount(t.amount), 0) * 100,
              ) / 100,
            groups: grouped,
          };
        });
        return jsonResult(result);
      }),
  );

  server.registerTool(
    'monthly_summary',
    {
      title: 'Monthly income and expenses',
      description:
        'Income, expenses and net per month for the last N months (transfers excluded by default). Amounts are decimal currency units.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        months: z.number().int().min(1).max(36).optional().describe('Number of months (default 6)'),
        end_date: z.string().optional().describe('End date YYYY-MM-DD (default today)'),
        include_transfers: z.boolean().optional(),
      },
    },
    async (args) =>
      runTool(async () => {
        const endDate = assertOptionalDate(args.end_date, 'end_date') ?? today();
        const months = args.months ?? 6;
        const startDate = startOfMonthsAgo(months - 1, new Date(`${endDate}T00:00:00`));
        const result = await client.withContextAndTransactions((context, transactions) => {
          const buckets = new Map<string, { income: number; expenses: number; count: number }>();
          for (const transaction of transactions) {
            if (!inDateRange(transaction, startDate, endDate)) continue;
            if (
              !args.include_transfers &&
              transaction.payee &&
              context.transferPayeeIds.has(transaction.payee)
            ) {
              continue;
            }
            const key = transaction.date.slice(0, 7);
            const bucket = buckets.get(key) ?? { income: 0, expenses: 0, count: 0 };
            const amount = centsToAmount(transaction.amount);
            if (amount >= 0) bucket.income += amount;
            else bucket.expenses += -amount;
            bucket.count += 1;
            buckets.set(key, bucket);
          }
          const rows = [...buckets.entries()]
            .toSorted(([a], [b]) => a.localeCompare(b))
            .map(([month, bucket]) => ({
              month,
              income: Math.round(bucket.income * 100) / 100,
              expenses: Math.round(bucket.expenses * 100) / 100,
              net: Math.round((bucket.income - bucket.expenses) * 100) / 100,
              transaction_count: bucket.count,
            }));
          return {
            start_date: startDate,
            end_date: endDate,
            include_transfers: Boolean(args.include_transfers),
            months: rows,
            total_income: Math.round(rows.reduce((s, r) => s + r.income, 0) * 100) / 100,
            total_expenses: Math.round(rows.reduce((s, r) => s + r.expenses, 0) * 100) / 100,
            total_net: Math.round(rows.reduce((s, r) => s + r.net, 0) * 100) / 100,
          };
        });
        return jsonResult(result);
      }),
  );

  server.registerTool(
    'budget_overview',
    {
      title: 'Budget month overview',
      description:
        'Budgeted, spent and remaining balance per category group/category for a month (YYYY-MM). Amounts are decimal currency units.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        month: z.string().optional().describe('YYYY-MM (default current month)'),
        include_hidden_categories: z.boolean().optional(),
      },
    },
    async (args) =>
      runTool(async () => {
        const month = args.month ?? monthString();
        if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('month must use YYYY-MM format');
        const data = await client.runRead(async () => api.getBudgetMonth(month));
        const formatted = formatBudgetMonth(data);
        if (!args.include_hidden_categories) {
          const groups = formatted.categoryGroups as Array<Record<string, unknown>>;
          formatted.categoryGroups = groups
            .filter(group => !group.hidden)
            .map(group =>
              Object.assign({}, group, {
                categories: (group.categories as Array<Record<string, unknown>> | undefined)?.filter(
                  category => !category.hidden,
                ),
              }),
            );
        }
        return jsonResult(formatted);
      }),
  );

  server.registerTool(
    'run_actualql',
    {
      title: 'Run ActualQL query (read-only)',
      description:
        'Execute a read-only ActualQL query on a budget table (transactions, accounts, categories, payees, tags, schedules, rules, budget tables...). Supports filter, select, group_by, order_by, limit, offset.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        table: z.string().min(1).describe('Table name, e.g. transactions'),
        filter: z.record(z.string(), z.unknown()).optional().describe('ActualQL filter expression'),
        select: z
          .union([z.string(), z.array(z.string()), z.record(z.string(), z.unknown())])
          .optional(),
        group_by: z.union([z.string(), z.array(z.string())]).optional(),
        order_by: z.union([z.string(), z.array(z.string())]).optional(),
        limit: z.number().int().min(1).max(1000).optional().describe('Default 200'),
        offset: z.number().int().min(0).optional(),
        raw: z.boolean().optional(),
        with_dead: z.boolean().optional().describe('Include deleted rows'),
      },
    },
    async (args) =>
      runTool(async () => {
        const table = args.table.trim();
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) {
          throw new Error(`Invalid table name "${table}"`);
        }
        const result = await client.runRead(async () => {
          let query = api.q(table);
          if (args.filter) query = query.filter(args.filter);
          if (args.select) query = query.select(args.select);
          if (args.group_by) query = query.groupBy(args.group_by);
          if (args.order_by) query = query.orderBy(args.order_by);
          if (args.raw) query = query.raw();
          if (args.with_dead) query = query.withDead();
          query = query.limit(args.limit ?? 200);
          if (args.offset !== undefined) query = query.offset(args.offset);
          return api.aqlQuery(query);
        });
        return jsonResult({ table, result });
      }),
  );
}
