import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import * as api from '@actual-app/api';
import type { APIPayeeEntity, APIRuleEntity } from '@actual-app/api/models';
import { resolvePayee, type ActualClient } from '../actual/client.js';
import {
  findDuplicatePayees,
  type PayeeDuplicateGroup,
} from '../actual/payees.js';
import {
  flattenTransactions,
  type TransactableTransaction,
} from '../actual/format.js';
import { jsonResult, runTool } from './shared.js';

function normalizeName(value: string): string {
  return value.trim().toLowerCase();
}

async function countTransactionsByPayee(): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const accounts = await api.getAccounts();
  for (const account of accounts) {
    const transactions = (await api.getTransactions(
      account.id,
      '1900-01-01',
      '9999-12-31',
    )) as unknown as TransactableTransaction[];
    for (const transaction of transactions) {
      const entries = flattenTransactions([transaction], account.id);
      for (const entry of entries) {
        const payeeId = entry.payee ?? transaction.payee;
        if (payeeId) counts.set(payeeId, (counts.get(payeeId) ?? 0) + 1);
      }
    }
  }
  return counts;
}

function ruleReferencesPayee(rule: APIRuleEntity | RuleLike, payeeId: string): boolean {
  const matches = (value: unknown): boolean => {
    if (value === payeeId) return true;
    if (Array.isArray(value)) return value.includes(payeeId);
    return false;
  };
  return (
    (rule.conditions ?? []).some(condition => matches(condition.value)) ||
    (rule.actions ?? []).some(action => matches(action.value))
  );
}

type RuleLike = {
  conditions?: Array<{ value?: unknown }>;
  actions?: Array<{ value?: unknown }>;
};

function summarizePayee(
  payee: APIPayeeEntity,
  counts: Map<string, number>,
): Record<string, unknown> {
  return {
    id: payee.id,
    name: payee.name,
    transfer_account_id: payee.transfer_acct ?? null,
    transaction_count: counts.get(payee.id) ?? 0,
  };
}

function formatDuplicateGroups(groups: PayeeDuplicateGroup[]): Record<string, unknown>[] {
  return groups.map(group => ({
    normalized_name: group.normalized_name,
    suggested_target_id: group.suggested_target_id,
    suggested_target_name: group.suggested_target_name,
    total_transactions: group.total_transactions,
    payee_count: group.payees.length,
    payees: group.payees,
  }));
}

async function inspectPayeeDeletion(payeeRef: string) {
  const [payees, counts, rules, schedules] = await Promise.all([
    api.getPayees(),
    countTransactionsByPayee(),
    api.getRules(),
    api.getSchedules(),
  ]);
  const target = resolvePayee(payeeRef, payees);
  if (target.transfer_acct) {
    throw new Error('Transfer payees cannot be deleted');
  }
  const transactionCount = counts.get(target.id) ?? 0;
  const ruleCount = rules.filter(rule => ruleReferencesPayee(rule as RuleLike, target.id)).length;
  const scheduleCount = schedules.filter(schedule => schedule.payee === target.id).length;
  return { target, transactionCount, ruleCount, scheduleCount };
}

export function registerPayeeTools(
  server: McpServer,
  client: ActualClient,
  readOnly = false,
  defaultIgnoreWords: string[] = [],
): void {
  server.registerTool(
    'list_payees',
    {
      title: 'List payees with usage',
      description:
        'List payees with their transaction count, optionally filtered by name. Transfer payees are excluded by default.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        search: z.string().optional().describe('Case-insensitive substring filter on payee name'),
        include_transfer_payees: z.boolean().optional().describe('Include account transfer payees'),
        only_unused: z.boolean().optional().describe('Only payees with no transactions'),
        limit: z.number().int().min(1).max(1000).optional().describe('Max rows (default 200)'),
      },
    },
    async ({ search, include_transfer_payees, only_unused, limit }) =>
      runTool(async () => {
        const result = await client.runRead(async () => {
          const [payees, counts] = await Promise.all([
            api.getPayees(),
            countTransactionsByPayee(),
          ]);
          const needle = search ? normalizeName(search) : undefined;
          const filtered = payees
            .filter(payee => include_transfer_payees || !payee.transfer_acct)
            .filter(payee => !needle || normalizeName(payee.name).includes(needle))
            .filter(payee => !only_unused || (counts.get(payee.id) ?? 0) === 0)
            .map(payee => summarizePayee(payee, counts))
            .toSorted(
              (a, b) =>
                Number(b.transaction_count) - Number(a.transaction_count) ||
                String(a.name).localeCompare(String(b.name)),
            );
          const max = limit ?? 200;
          return {
            total_matched: filtered.length,
            returned: Math.min(filtered.length, max),
            truncated: filtered.length > max,
            payees: filtered.slice(0, max),
          };
        });
        return jsonResult(result);
      }),
  );

  server.registerTool(
    'find_duplicate_payees',
    {
      title: 'Find duplicate payees',
      description:
        'Detect likely duplicate payees by normalizing names (stripping dates, card numbers, currency codes and punctuation). Returns groups with transaction counts and a suggested target (most used payee). Read-only.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        min_group_size: z
          .number()
          .int()
          .min(2)
          .optional()
          .describe('Minimum number of payees per group (default 2)'),
        search: z
          .string()
          .optional()
          .describe('Case-insensitive substring filter on normalized/group or payee names'),
        offset: z.number().int().min(0).optional().describe('Groups offset for paging (default 0)'),
        limit: z.number().int().min(1).max(200).optional().describe('Max groups (default 25)'),
        ignore_words: z
          .array(z.string().min(1))
          .optional()
          .describe(
            'Bank/locale-specific words or phrases to remove during normalization (case-insensitive), e.g. ["card number"]',
          ),
        strip_dates: z
          .boolean()
          .optional()
          .describe('Strip date-like tokens (default true)'),
        strip_long_numbers: z
          .boolean()
          .optional()
          .describe('Strip numeric tokens with 4+ digits (default true)'),
        strip_currency_codes: z
          .boolean()
          .optional()
          .describe('Strip common ISO currency codes (default true)'),
      },
    },
    async ({
      min_group_size,
      search,
      offset,
      limit,
      ignore_words,
      strip_dates,
      strip_long_numbers,
      strip_currency_codes,
    }) =>
      runTool(async () => {
        const result = await client.runRead(async () => {
          const [payees, counts] = await Promise.all([
            api.getPayees(),
            countTransactionsByPayee(),
          ]);
          const needle = search?.trim().toLowerCase();
          const groups = findDuplicatePayees(payees, counts, {
            ignoreWords: [...defaultIgnoreWords, ...(ignore_words ?? [])],
            ...(strip_dates !== undefined ? { stripDates: strip_dates } : {}),
            ...(strip_long_numbers !== undefined
              ? { stripLongNumbers: strip_long_numbers }
              : {}),
            ...(strip_currency_codes !== undefined
              ? { stripCurrencyCodes: strip_currency_codes }
              : {}),
          })
            .filter(group => group.payees.length >= (min_group_size ?? 2))
            .filter(
              group =>
                !needle ||
                group.normalized_name.toLowerCase().includes(needle) ||
                group.payees.some(payee => payee.name.toLowerCase().includes(needle)),
            );
          const start = offset ?? 0;
          const max = limit ?? 25;
          const page = groups.slice(start, start + max);
          return {
            total_payees: payees.length,
            total_duplicate_groups: groups.length,
            total_duplicate_payees: groups.reduce((sum, group) => sum + group.payees.length, 0),
            offset: start,
            returned: page.length,
            truncated: start + page.length < groups.length,
            groups: formatDuplicateGroups(page),
          };
        });
        return jsonResult(result);
      }),
  );

  if (readOnly) return;

  server.registerTool(
    'update_payee',
    {
      title: 'Rename a payee',
      description: 'Rename a non-transfer payee. Names must be unique (case-insensitive).',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        payee: z.string().min(1).describe('Payee name or id'),
        new_name: z.string().min(1).describe('New payee name'),
      },
    },
    async ({ payee, new_name }) =>
      runTool(async () => {
        const name = new_name.trim();
        if (!name) throw new Error('Payee name cannot be empty');
        const result = await client.runWrite(async () => {
          const payees = await api.getPayees();
          const target = resolvePayee(payee, payees);
          if (target.transfer_acct) {
            throw new Error('Transfer payees cannot be renamed');
          }
          const duplicate = payees.find(
            candidate =>
              candidate.id !== target.id &&
              normalizeName(candidate.name) === normalizeName(name),
          );
          if (duplicate) {
            throw new Error(`Payee "${duplicate.name}" already exists (id: ${duplicate.id})`);
          }
          await api.updatePayee(target.id, { name });
          return { id: target.id, old_name: target.name, name };
        });
        return jsonResult({ updated: result });
      }),
  );

  server.registerTool(
    'merge_payees',
    {
      title: 'Merge duplicate payees',
      description:
        'Merge one or more source payees into a target payee (transactions and rules follow the target). Without confirm=true returns a preview; call again with confirm=true to merge. Optionally rename the target after merging.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        target: z.string().min(1).describe('Target payee name or id'),
        sources: z.array(z.string().min(1)).min(1).max(1000).describe('Source payee names or ids to merge into target'),
        new_name: z
          .string()
          .min(1)
          .optional()
          .describe('Optional new name for the target payee after merge'),
        confirm: z.boolean().optional().describe('Must be true to actually merge'),
      },
    },
    async ({ target, sources, new_name, confirm }) =>
      runTool(async () => {
        const newName = new_name?.trim();
        if (new_name !== undefined && !newName) {
          throw new Error('new_name cannot be empty');
        }
        if (!confirm) {
          const preview = await client.runRead(async () => {
            const [payees, counts] = await Promise.all([
              api.getPayees(),
              countTransactionsByPayee(),
            ]);
            const targetPayee = resolvePayee(target, payees);
            const sourcePayees = [...new Map(sources.map(ref => { const resolved = resolvePayee(ref, payees); return [resolved.id, resolved]; })).values()];
            if (sourcePayees.some(p => p.id === targetPayee.id)) {
              throw new Error('Target payee cannot also be a source');
            }
            if (targetPayee.transfer_acct || sourcePayees.some(p => p.transfer_acct)) {
              throw new Error('Transfer payees cannot be merged');
            }
            if (newName) {
              const duplicate = payees.find(
                candidate =>
                  candidate.id !== targetPayee.id &&
                  !sourcePayees.some(source => source.id === candidate.id) &&
                  normalizeName(candidate.name) === normalizeName(newName),
              );
              if (duplicate) {
                throw new Error(`Payee "${duplicate.name}" already exists (id: ${duplicate.id})`);
              }
            }
            return {
              target: summarizePayee(targetPayee, counts),
              sources: sourcePayees.map(payee => summarizePayee(payee, counts)),
              total_transactions_to_merge: sourcePayees.reduce(
                (sum, payee) => sum + (counts.get(payee.id) ?? 0),
                0,
              ),
              new_name: newName ?? targetPayee.name,
            };
          });
          return jsonResult({
            preview: true,
            message: 'Call merge_payees again with confirm=true to merge these payees.',
            merge: preview,
          });
        }

        const result = await client.runWrite(async () => {
          const [payees, counts] = await Promise.all([
            api.getPayees(),
            countTransactionsByPayee(),
          ]);
          const targetPayee = resolvePayee(target, payees);
          const sourcePayees = [...new Map(sources.map(ref => { const resolved = resolvePayee(ref, payees); return [resolved.id, resolved]; })).values()];
          if (sourcePayees.some(p => p.id === targetPayee.id)) {
            throw new Error('Target payee cannot also be a source');
          }
          if (targetPayee.transfer_acct || sourcePayees.some(p => p.transfer_acct)) {
            throw new Error('Transfer payees cannot be merged');
          }
          if (newName) {
            const duplicate = payees.find(
              candidate =>
                candidate.id !== targetPayee.id &&
                !sourcePayees.some(source => source.id === candidate.id) &&
                normalizeName(candidate.name) === normalizeName(newName),
            );
            if (duplicate) {
              throw new Error(`Payee "${duplicate.name}" already exists (id: ${duplicate.id})`);
            }
          }
          const sourceIds = sourcePayees.map(payee => payee.id);
          const movedTransactions = sourceIds.reduce(
            (sum, id) => sum + (counts.get(id) ?? 0),
            0,
          );
          await api.mergePayees(targetPayee.id, sourceIds);
          if (newName && newName !== targetPayee.name) {
            await api.updatePayee(targetPayee.id, { name: newName });
          }
          return {
            id: targetPayee.id,
            name: newName ?? targetPayee.name,
            merged_payees: sourcePayees.map(payee => ({ id: payee.id, name: payee.name })),
            merged_count: sourcePayees.length,
            moved_transactions: movedTransactions,
          };
        });
        return jsonResult({ merged: result });
      }),
  );

  server.registerTool(
    'delete_payee',
    {
      title: 'Delete an unused payee',
      description:
        'Delete a payee only if it has no transactions, no schedules and is not referenced by any rule. Without confirm=true returns a preview; call again with confirm=true to delete. Use merge_payees for payees with transactions.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        payee: z.string().min(1).describe('Payee name or id'),
        confirm: z.boolean().optional().describe('Must be true to actually delete'),
      },
    },
    async ({ payee, confirm }) =>
      runTool(async () => {
        if (!confirm) {
          const preview = await client.runRead(async () => {
            const info = await inspectPayeeDeletion(payee);
            return {
              id: info.target.id,
              name: info.target.name,
              transaction_count: info.transactionCount,
              rule_references: info.ruleCount,
              schedule_references: info.scheduleCount,
              deletable:
                info.transactionCount === 0 &&
                info.ruleCount === 0 &&
                info.scheduleCount === 0,
            };
          });
          return jsonResult({
            preview: true,
            message:
              'Call delete_payee again with confirm=true to delete this payee if deletable is true.',
            payee: preview,
          });
        }

        const deleted = await client.runWrite(async () => {
          const info = await inspectPayeeDeletion(payee);
          if (info.transactionCount > 0) {
            throw new Error(
              `Payee "${info.target.name}" has ${info.transactionCount} transaction(s); use merge_payees or update_payee instead`,
            );
          }
          if (info.ruleCount > 0) {
            throw new Error(
              `Payee "${info.target.name}" is referenced by ${info.ruleCount} rule(s); update rules first`,
            );
          }
          if (info.scheduleCount > 0) {
            throw new Error(
              `Payee "${info.target.name}" is referenced by ${info.scheduleCount} schedule(s); update schedules first`,
            );
          }
          await api.deletePayee(info.target.id);
          return { id: info.target.id, name: info.target.name };
        });
        return jsonResult({ deleted });
      }),
  );
}
