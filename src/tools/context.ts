import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import * as api from '@actual-app/api';
import type { ActualClient } from '../actual/client.js';
import {
  centsToAmount,
  formatSchedule,
  sumAccountBalanceCents,
  type LookupContext,
  type TransactableTransaction,
} from '../actual/format.js';
import { parseTags } from '../actual/tags.js';
import { jsonResult, runTool } from './shared.js';

export function registerContextTools(server: McpServer, client: ActualClient): void {
  server.registerTool(
    'get_context',
    {
      title: 'Get Actual budget context',
      description:
        'List accounts with balances, category groups/categories, payees, tags and schedules. Start here to resolve names and IDs before other tools.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        include_closed_accounts: z.boolean().optional().describe('Include closed accounts (default false)'),
        include_hidden_categories: z.boolean().optional().describe('Include hidden categories (default false)'),
      },
    },
    async ({ include_closed_accounts, include_hidden_categories }) =>
      runTool(async () => {
        const result = await client.runRead(async () => {
          const [accounts, categoryGroups, categories, payees, tags, schedules, prefs] =
            await Promise.all([
              api.getAccounts(),
              api.getCategoryGroups(),
              api.getCategories(),
              api.getPayees(),
              api.getTags(),
              api.getSchedules(),
              api.getPreferences(),
            ]);
          const visibleAccounts = include_closed_accounts
            ? accounts
            : accounts.filter(account => !account.closed);
          const visibleCategories = include_hidden_categories
            ? categories
            : categories.filter(category => !category.hidden);
          const visibleGroups = include_hidden_categories
            ? categoryGroups
            : categoryGroups.filter(group => !group.hidden);
          const balances = new Map<string, number>();
          for (const account of accounts) {
            const transactions = (await api.getTransactions(
              account.id,
              '1900-01-01',
              '9999-12-31',
            )) as unknown as TransactableTransaction[];
            // Match the Actual UI account balance, which sums every transaction
            // (including future-dated entries). api.getAccountBalance() excludes
            // transactions after today and can therefore differ from the UI.
            balances.set(
              account.id,
              centsToAmount(sumAccountBalanceCents(transactions, account.id)),
            );
          }
          const lookup: LookupContext = {
            accounts,
            categories,
            categoryGroups,
            payees,
            tags,
            accountNames: new Map(accounts.map(a => [a.id, a.name])),
            categoryNames: new Map(categories.map(c => [c.id, c.name])),
            categoryGroupNames: new Map(categoryGroups.map(g => [g.id, g.name])),
            payeeNames: new Map(payees.map(p => [p.id, p.name])),
            transferPayeeIds: new Set(payees.filter(p => p.transfer_acct).map(p => p.id)),
          };

          const groupsWithCategories = visibleGroups.map(group => ({
            id: group.id,
            name: group.name,
            is_income: Boolean(group.is_income),
            hidden: Boolean(group.hidden),
            categories: visibleCategories
              .filter(category => category.group_id === group.id)
              .map(category => ({
                id: category.id,
                name: category.name,
                is_income: Boolean(category.is_income),
                hidden: Boolean(category.hidden),
              })),
          }));

          return {
            server_url: process.env.ACTUAL_SERVER_URL ?? null,
            budget_sync_id: process.env.ACTUAL_BUDGET_SYNC_ID ?? null,
            read_only: process.env.ACTUAL_READ_ONLY ?? null,
            preferences: { numberFormat: prefs.numberFormat ?? null, currency: prefs.defaultCurrencyCode ?? null },
            accounts: visibleAccounts.map(account => ({
              id: account.id,
              name: account.name,
              offbudget: Boolean(account.offbudget),
              closed: Boolean(account.closed),
              balance: balances.get(account.id) ?? 0,
            })),
            category_groups: groupsWithCategories,
            payees: payees.map(payee => ({
              id: payee.id,
              name: payee.name,
              transfer_account_id: payee.transfer_acct ?? null,
            })),
            tags,
            schedules: schedules.map(schedule => formatSchedule(schedule, lookup)),
          };
        });
        return jsonResult(result);
      }),
  );

  server.registerTool(
    'list_tags',
    {
      title: 'List tags with usage',
      description:
        'List managed tags with their color/description and count how many transactions currently carry each #tag in notes.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        include_unmanaged: z
          .boolean()
          .optional()
          .describe('Also list #tags found in transaction notes but not in the managed tag list'),
      },
    },
    async ({ include_unmanaged }) =>
      runTool(async () => {
        const data = await client.withContextAndTransactions(async (context, transactions) => {
          const usage = new Map<string, number>();
          for (const transaction of transactions) {
            for (const tag of parseTags(transaction.notes)) {
              usage.set(tag, (usage.get(tag) ?? 0) + 1);
            }
          }
          const managed = context.rawTags.map(tag => ({
            id: tag.id,
            tag: tag.tag,
            color: tag.color ?? null,
            description: tag.description ?? null,
            transaction_count: usage.get(tag.tag) ?? 0,
          }));
          const managedNames = new Set(context.rawTags.map(tag => tag.tag));
          const unmanaged = include_unmanaged
            ? [...usage.entries()]
                .filter(([tag]) => !managedNames.has(tag))
                .map(([tag, count]) => ({ tag, transaction_count: count }))
            : undefined;
          return { tags: managed, ...(unmanaged ? { unmanaged_tags: unmanaged } : {}) };
        });
        return jsonResult(data);
      }),
  );

  server.registerTool(
    'list_rules',
    {
      title: 'List categorization rules',
      description: 'List all actual rules (conditions and actions) used to categorize transactions.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {},
    },
    async () =>
      runTool(async () => {
        const rules = await client.runRead(async () => api.getRules());
        return jsonResult({ rules });
      }),
  );
}
