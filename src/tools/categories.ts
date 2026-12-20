import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import * as api from '@actual-app/api';
import {
  resolveCategory,
  resolveCategoryGroup,
  type ActualClient,
} from '../actual/client.js';
import {
  flattenTransactions,
  type TransactableTransaction,
} from '../actual/format.js';
import {jsonResult, runTool} from './shared.js';

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

function requireName(value: string, kind: string): string {
  const name = value.trim();
  if (!name) throw new Error(`${kind} name cannot be empty`);
  return name;
}

async function countTransactionsForCategories(
  categoryIds: Set<string>,
): Promise<number> {
  if (categoryIds.size === 0) return 0;
  const accounts = await api.getAccounts();
  let count = 0;
  for (const account of accounts) {
    const transactions = (await api.getTransactions(
      account.id,
      '1900-01-01',
      '9999-12-31',
    )) as unknown as TransactableTransaction[];
    for (const transaction of flattenTransactions(transactions, account.id)) {
      if (transaction.category && categoryIds.has(transaction.category)) count++;
    }
  }
  return count;
}

export function registerCategoryTools(server: McpServer, client: ActualClient): void {
  server.registerTool(
    'create_category_group',
    {
      title: 'Create a category group',
      description:
        'Create a new expense category group. Group names must be unique. Use create_category to add categories to it.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        name: z.string().min(1).describe('Unique category group name'),
        hidden: z.boolean().optional().describe('Create hidden (default false)'),
      },
    },
    async ({ name, hidden }) =>
      runTool(async () => {
        const groupName = requireName(name, 'Category group');
        const created = await client.runWrite(async () => {
          const groups = await api.getCategoryGroups();
          const duplicate = groups.find(
            group => normalize(group.name) === normalize(groupName),
          );
          if (duplicate) {
            throw new Error(
              `Category group "${duplicate.name}" already exists (id: ${duplicate.id})`,
            );
          }
          const id = await api.createCategoryGroup({
            name: groupName,
            is_income: false,
            hidden: hidden ?? false,
          });
          return { id, name: groupName, hidden: hidden ?? false };
        });
        return jsonResult({ created });
      }),
  );

  server.registerTool(
    'update_category_group',
    {
      title: 'Update a category group',
      description: 'Rename or hide/show an existing category group.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        group: z.string().min(1).describe('Category group name or id'),
        new_name: z.string().min(1).optional().describe('New group name'),
        hidden: z.boolean().optional(),
      },
    },
    async ({ group, new_name, hidden }) =>
      runTool(async () => {
        if (new_name === undefined && hidden === undefined) {
          throw new Error('Provide at least one of new_name or hidden');
        }
        const result = await client.runWrite(async () => {
          const groups = await api.getCategoryGroups();
          const target = resolveCategoryGroup(group, groups);
          const fields: { name?: string; hidden?: boolean } = {};
          if (new_name !== undefined) {
            const name = requireName(new_name, 'Category group');
            const duplicate = groups.find(
              candidate =>
                candidate.id !== target.id &&
                normalize(candidate.name) === normalize(name),
            );
            if (duplicate) {
              throw new Error(
                `Category group "${duplicate.name}" already exists (id: ${duplicate.id})`,
              );
            }
            fields.name = name;
          }
          if (hidden !== undefined) fields.hidden = hidden;
          await api.updateCategoryGroup(target.id, fields);
          return {
            id: target.id,
            old_name: target.name,
            name: fields.name ?? target.name,
            hidden: fields.hidden ?? Boolean(target.hidden),
          };
        });
        return jsonResult({ updated: result });
      }),
  );

  server.registerTool(
    'delete_category_group',
    {
      title: 'Delete a category group',
      description:
        'Delete a category group and its categories. Without confirm=true returns a preview; call again with confirm=true to delete. Optionally transfer transactions/budget to another category via transfer_category.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        group: z.string().min(1).describe('Category group name or id'),
        transfer_category: z
          .string()
          .optional()
          .describe('Optional destination category name or id for transactions/budget'),
        confirm: z.boolean().optional(),
      },
    },
    async ({ group, transfer_category, confirm }) =>
      runTool(async () => {
        if (!confirm) {
          const preview = await client.runRead(async () => {
            const [groups, categories] = await Promise.all([
              api.getCategoryGroups(),
              api.getCategories(),
            ]);
            const target = resolveCategoryGroup(group, groups);
            const children = categories.filter(category => category.group_id === target.id);
            const transfer = transfer_category
              ? resolveCategory(transfer_category, categories)
              : undefined;
            if (
              transfer &&
              Boolean(transfer.is_income) !== Boolean(target.is_income)
            ) {
              throw new Error(
                'transfer_category must have the same income/expense type as the group',
              );
            }
            const transactionCount = await countTransactionsForCategories(
              new Set(children.map(category => category.id)),
            );
            return {
              id: target.id,
              name: target.name,
              hidden: Boolean(target.hidden),
              is_income: Boolean(target.is_income),
              categories: children.map(category => ({
                id: category.id,
                name: category.name,
              })),
              transaction_count: transactionCount,
              transfer_category: transfer
                ? { id: transfer.id, name: transfer.name }
                : null,
            };
          });
          return jsonResult({
            preview: true,
            message:
              'Call delete_category_group again with confirm=true to delete this group and its categories.',
            group: preview,
          });
        }

        const deleted = await client.runWrite(async () => {
          const [groups, categories] = await Promise.all([
            api.getCategoryGroups(),
            api.getCategories(),
          ]);
          const target = resolveCategoryGroup(group, groups);
          const children = categories.filter(category => category.group_id === target.id);
          const transfer = transfer_category
            ? resolveCategory(transfer_category, categories)
            : undefined;
          if (transfer && Boolean(transfer.is_income) !== Boolean(target.is_income)) {
            throw new Error(
              'transfer_category must have the same income/expense type as the group',
            );
          }
          await api.deleteCategoryGroup(target.id, transfer?.id);
          return {
            id: target.id,
            name: target.name,
            deleted_categories: children.length,
            transfer_category_id: transfer?.id ?? null,
          };
        });
        return jsonResult({ deleted });
      }),
  );

  server.registerTool(
    'create_category',
    {
      title: 'Create a category',
      description:
        'Create a new category in an existing category group. Category names must be unique within the group.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        name: z.string().min(1).describe('Category name'),
        group: z.string().min(1).describe('Category group name or id'),
        is_income: z
          .boolean()
          .optional()
          .describe('Income category (defaults to the group type)'),
        hidden: z.boolean().optional().describe('Create hidden (default false)'),
      },
    },
    async ({ name, group, is_income, hidden }) =>
      runTool(async () => {
        const categoryName = requireName(name, 'Category');
        const created = await client.runWrite(async () => {
          const [groups, categories] = await Promise.all([
            api.getCategoryGroups(),
            api.getCategories(),
          ]);
          const targetGroup = resolveCategoryGroup(group, groups);
          const duplicate = categories.find(
            category =>
              category.group_id === targetGroup.id &&
              normalize(category.name) === normalize(categoryName),
          );
          if (duplicate) {
            throw new Error(
              `Category "${duplicate.name}" already exists in group "${targetGroup.name}" (id: ${duplicate.id})`,
            );
          }
          const income = is_income ?? Boolean(targetGroup.is_income);
          const id = await api.createCategory({
            name: categoryName,
            group_id: targetGroup.id,
            is_income: income,
            hidden: hidden ?? false,
          });
          return {
            id,
            name: categoryName,
            group_id: targetGroup.id,
            group: targetGroup.name,
            is_income: income,
            hidden: hidden ?? false,
          };
        });
        return jsonResult({ created });
      }),
  );

  server.registerTool(
    'update_category',
    {
      title: 'Update a category',
      description:
        'Rename a category, move it to another category group, or hide/show it.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        category: z.string().min(1).describe('Category name or id'),
        new_name: z.string().min(1).optional().describe('New category name'),
        group: z.string().optional().describe('Move to another category group (name or id)'),
        hidden: z.boolean().optional(),
      },
    },
    async ({ category, new_name, group, hidden }) =>
      runTool(async () => {
        if (new_name === undefined && group === undefined && hidden === undefined) {
          throw new Error('Provide at least one of new_name, group or hidden');
        }
        const result = await client.runWrite(async () => {
          const [groups, categories] = await Promise.all([
            api.getCategoryGroups(),
            api.getCategories(),
          ]);
          const target = resolveCategory(category, categories);
          const fields: { name?: string; group_id?: string; hidden?: boolean } = {};
          if (new_name !== undefined) {
            fields.name = requireName(new_name, 'Category');
          }
          if (group !== undefined) {
            fields.group_id = resolveCategoryGroup(group, groups).id;
          }
          if (hidden !== undefined) fields.hidden = hidden;

          const targetGroupId = fields.group_id ?? target.group_id;
          const finalName = fields.name ?? target.name;
          const duplicate = categories.find(
            candidate =>
              candidate.id !== target.id &&
              candidate.group_id === targetGroupId &&
              normalize(candidate.name) === normalize(finalName),
          );
          if (duplicate) {
            throw new Error(
              `Category "${duplicate.name}" already exists in this group (id: ${duplicate.id})`,
            );
          }

          await api.updateCategory(target.id, fields);
          return {
            id: target.id,
            old_name: target.name,
            name: finalName,
            group_id: targetGroupId,
            hidden: fields.hidden ?? Boolean(target.hidden),
          };
        });
        return jsonResult({ updated: result });
      }),
  );

  server.registerTool(
    'delete_category',
    {
      title: 'Delete a category',
      description:
        'Delete a category. Without confirm=true returns a preview; call again with confirm=true to delete. Optionally move transactions/budget to transfer_category.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        category: z.string().min(1).describe('Category name or id'),
        transfer_category: z
          .string()
          .optional()
          .describe('Optional destination category name or id (same income/expense type)'),
        confirm: z.boolean().optional(),
      },
    },
    async ({ category, transfer_category, confirm }) =>
      runTool(async () => {
        if (!confirm) {
          const preview = await client.runRead(async () => {
            const [groups, categories] = await Promise.all([
              api.getCategoryGroups(),
              api.getCategories(),
            ]);
            const target = resolveCategory(category, categories);
            const group = groups.find(g => g.id === target.group_id);
            const transfer = transfer_category
              ? resolveCategory(transfer_category, categories)
              : undefined;
            if (transfer && transfer.id === target.id) {
              throw new Error('transfer_category cannot be the deleted category');
            }
            if (
              transfer &&
              Boolean(transfer.is_income) !== Boolean(target.is_income)
            ) {
              throw new Error(
                'transfer_category must have the same income/expense type as the category',
              );
            }
            const transactionCount = await countTransactionsForCategories(
              new Set([target.id]),
            );
            return {
              id: target.id,
              name: target.name,
              group: group?.name ?? target.group_id,
              is_income: Boolean(target.is_income),
              hidden: Boolean(target.hidden),
              transaction_count: transactionCount,
              transfer_category: transfer
                ? { id: transfer.id, name: transfer.name }
                : null,
            };
          });
          return jsonResult({
            preview: true,
            message:
              'Call delete_category again with confirm=true to delete this category.',
            category: preview,
          });
        }

        const deleted = await client.runWrite(async () => {
          const categories = await api.getCategories();
          const target = resolveCategory(category, categories);
          const transfer = transfer_category
            ? resolveCategory(transfer_category, categories)
            : undefined;
          if (transfer && transfer.id === target.id) {
            throw new Error('transfer_category cannot be the deleted category');
          }
          if (transfer && Boolean(transfer.is_income) !== Boolean(target.is_income)) {
            throw new Error(
              'transfer_category must have the same income/expense type as the category',
            );
          }
          await api.deleteCategory(target.id, transfer?.id);
          return {
            id: target.id,
            name: target.name,
            transfer_category_id: transfer?.id ?? null,
          };
        });
        return jsonResult({ deleted });
      }),
  );
}
