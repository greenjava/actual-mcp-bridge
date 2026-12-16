import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import * as api from '@actual-app/api';
import {
  resolveAccount,
  resolveCategory,
  resolveCategoryGroup,
  resolvePayee,
  type ActualClient,
} from '../actual/client.js';
import { amountToCents } from '../actual/format.js';
import { jsonResult, runTool } from './shared.js';

const conditionSchema = z.object({
  field: z
    .string()
    .min(1)
    .describe(
      'payee, payee_name, imported_payee, category, category_group, account, amount, date, notes, cleared, reconciled, transfer, saved',
    ),
  op: z
    .string()
    .min(1)
    .describe('is, isNot, contains, doesNotContain, oneOf, notOneOf, gt, gte, lt, lte, hasTags, hasAnyTag...'),
  value: z.unknown().describe('Condition value. Names are resolved to IDs for payee/category/category_group/account; amount is in currency units.'),
});

const actionSchema = z.object({
  op: z.enum(['set', 'prepend-notes', 'append-notes']).optional().describe('Default set'),
  field: z.string().optional().describe('Required for op=set: category, payee, account, notes'),
  value: z.unknown(),
});

export function registerRuleTools(server: McpServer, client: ActualClient): void {
  server.registerTool(
    'create_rule',
    {
      title: 'Create a categorization rule',
      description:
        'Create an Actual rule. conditions/actions reference names or IDs; names are resolved to IDs automatically for payee, category, category_group and account. Amount values are in currency units.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      inputSchema: {
        stage: z.enum(['pre', 'default', 'post']).optional().describe('Rule stage (default: default)'),
        conditions_op: z.enum(['and', 'or']).optional().describe('Combine conditions with and/or (default and)'),
        conditions: z.array(conditionSchema).min(1),
        actions: z.array(actionSchema).min(1),
      },
    },
    async (args) =>
      runTool(async () => {
        const result = await client.runWrite(async () => {
          const [accounts, categories, groups, payees] = await Promise.all([
            api.getAccounts(),
            api.getCategories({ hidden: true }),
            api.getCategoryGroups({ hidden: true }),
            api.getPayees(),
          ]);

          const mapOneOrMany = (
            op: string,
            value: unknown,
            resolver: (ref: string) => string,
          ): unknown => {
            if (op === 'oneOf' || op === 'notOneOf') {
              if (!Array.isArray(value)) {
                throw new Error(`Condition op "${op}" requires an array of values`);
              }
              return value.map(item => resolver(String(item)));
            }
            return resolver(String(value));
          };

          const conditions = args.conditions.map(condition => {
            const { field, op, value } = condition;
            if (field === 'payee') {
              if (!['is', 'isNot', 'oneOf', 'notOneOf'].includes(op)) {
                throw new Error(
                  `Unsupported op "${op}" for field "payee"; use payee_name or imported_payee for text matching`,
                );
              }
              return {
                field,
                op,
                value: mapOneOrMany(op, value, ref => resolvePayee(ref, payees).id),
              };
            }
            if (field === 'category') {
              if (!['is', 'isNot', 'oneOf', 'notOneOf'].includes(op)) {
                throw new Error(`Unsupported op "${op}" for field "category"`);
              }
              return {
                field,
                op,
                value: mapOneOrMany(op, value, ref => resolveCategory(ref, categories).id),
              };
            }
            if (field === 'category_group') {
              if (!['is', 'isNot', 'oneOf', 'notOneOf'].includes(op)) {
                throw new Error(`Unsupported op "${op}" for field "category_group"`);
              }
              return {
                field,
                op,
                value: mapOneOrMany(op, value, ref => resolveCategoryGroup(ref, groups).id),
              };
            }
            if (field === 'account') {
              if (!['is', 'isNot', 'oneOf', 'notOneOf'].includes(op)) {
                throw new Error(`Unsupported op "${op}" for field "account"`);
              }
              return {
                field,
                op,
                value: mapOneOrMany(op, value, ref => resolveAccount(ref, accounts).id),
              };
            }
            if (field === 'amount') {
              if (op === 'isbetween') {
                const range = value as { min?: number; max?: number; num1?: number; num2?: number };
                const min = range?.min ?? range?.num1;
                const max = range?.max ?? range?.num2;
                if (typeof min !== 'number' || typeof max !== 'number') {
                  throw new Error('amount isbetween expects {min, max} or {num1, num2}');
                }
                return {
                  field,
                  op,
                  value: { num1: amountToCents(min), num2: amountToCents(max) },
                };
              }
              if (typeof value !== 'number') {
                throw new Error('amount condition requires a numeric value');
              }
              return { field, op, value: amountToCents(value) };
            }
            if (field === 'date' && op === 'isbetween') {
              return { field, op, value };
            }
            return { field, op, value };
          });

          const actions = args.actions.map(action => {
            const op = action.op ?? 'set';
            if (op !== 'set') {
              if (typeof action.value !== 'string') {
                throw new Error(`Action op "${op}" requires a string value`);
              }
              return { op, value: action.value };
            }
            if (!action.field) throw new Error('Action with op=set requires a field');
            if (action.field === 'category') {
              return { op, field: 'category', value: resolveCategory(String(action.value), categories).id };
            }
            if (action.field === 'payee') {
              return { op, field: 'payee', value: resolvePayee(String(action.value), payees).id };
            }
            if (action.field === 'account') {
              return { op, field: 'account', value: resolveAccount(String(action.value), accounts).id };
            }
            return { op, field: action.field, value: action.value };
          });

          const created = await api.createRule({
            stage: args.stage ?? 'default',
            conditionsOp: args.conditions_op ?? 'and',
            conditions,
            actions,
          } as never);
          return { id: created.id, stage: args.stage ?? 'default', conditions, actions };
        });
        return jsonResult({ created: result });
      }),
  );

  server.registerTool(
    'delete_rule',
    {
      title: 'Delete a rule',
      description:
        'Delete a rule by id. Without confirm=true returns a preview; call again with confirm=true to delete.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      inputSchema: {
        rule_id: z.string().min(1),
        confirm: z.boolean().optional(),
      },
    },
    async ({ rule_id, confirm }) =>
      runTool(async () => {
        if (!confirm) {
          const preview = await client.runRead(async () => {
            const rules = await api.getRules();
            const rule = rules.find(r => r.id === rule_id);
            if (!rule) throw new Error(`Unknown rule id "${rule_id}"`);
            return rule;
          });
          return jsonResult({
            preview: true,
            message: 'Call delete_rule again with confirm=true to delete this rule.',
            rule: preview,
          });
        }
        const deleted = await client.runWrite(async () => {
          const result = await api.deleteRule(rule_id);
          if (!result) throw new Error(`Rule "${rule_id}" was not deleted (not found?)`);
          return { id: rule_id };
        });
        return jsonResult({ deleted });
      }),
  );
}
