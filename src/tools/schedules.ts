import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import * as api from '@actual-app/api';
import {
  resolveAccount,
  resolveCategory,
  resolvePayee,
  resolveSchedule,
  type ActualClient,
} from '../actual/client.js';
import {
  addMonths,
  amountToCents,
  centsToAmount,
  formatSchedule,
  today,
} from '../actual/format.js';
import { parseTags } from '../actual/tags.js';
import {
  assertDate,
  assertOptionalDate,
  jsonResult,
  runTool,
 
} from './shared.js';

const dateField = z.string().describe('Date YYYY-MM-DD');
const frequencyField = z.enum(['once', 'daily', 'weekly', 'monthly', 'yearly']);
const endModeField = z.enum(['never', 'after_n_occurrences', 'on_date']);
const patternField = z.object({
  value: z.number().int().min(0),
  type: z.enum(['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'day']),
});

export type ScheduleDateInput = {
  start_date: string;
  frequency?: 'once' | 'daily' | 'weekly' | 'monthly' | 'yearly';
  interval?: number;
  end_mode?: 'never' | 'after_n_occurrences' | 'on_date';
  end_occurrences?: number;
  end_date?: string;
  skip_weekend?: boolean;
  weekend_solve_mode?: 'before' | 'after';
  patterns?: Array<{ value: number; type: 'SU' | 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'day' }>;
};

export function buildScheduleDate(input: ScheduleDateInput): string | Record<string, unknown> {
  const start = assertDate(input.start_date, 'start_date');
  const frequency = input.frequency ?? 'monthly';
  if (frequency === 'once') return start;

  const endMode = input.end_mode ?? 'never';
  if (endMode === 'after_n_occurrences') {
    if (!input.end_occurrences || input.end_occurrences < 1) {
      throw new Error('end_occurrences (>= 1) is required when end_mode is after_n_occurrences');
    }
  }
  if (endMode === 'on_date') {
    if (!input.end_date) {
      throw new Error('end_date (YYYY-MM-DD) is required when end_mode is on_date');
    }
    assertDate(input.end_date, 'end_date');
  }

  const date: Record<string, unknown> = {
    frequency,
    interval: input.interval ?? 1,
    start,
    endMode,
  };
  if (endMode === 'after_n_occurrences') date.endOccurrences = input.end_occurrences;
  if (endMode === 'on_date') date.endDate = input.end_date;
  if (input.skip_weekend !== undefined) date.skipWeekend = input.skip_weekend;
  if (input.weekend_solve_mode !== undefined) date.weekendSolveMode = input.weekend_solve_mode;
  if (input.patterns !== undefined) date.patterns = input.patterns;
  return date;
}

async function resolveOrCreatePayee(
  ref: string,
  payees: Array<{ id: string; name: string; transfer_acct?: string }>,
  createIfMissing: boolean,
): Promise<{ id: string; name: string; created: boolean }> {
  try {
    const existing = resolvePayee(ref, payees);
    return { id: existing.id, name: existing.name, created: false };
  } catch (error) {
    if (!createIfMissing) throw error;
    const name = ref.trim();
    if (!name) throw new Error('Payee name cannot be empty', { cause: error });
    const id = await api.createPayee({ name });
    return { id, name, created: true };
  }
}

export function registerScheduleTools(
  server: McpServer,
  client: ActualClient,
  readOnly = false,
): void {
  server.registerTool(
    'list_schedules',
    {
      title: 'List schedules',
      description:
        'List all scheduled transactions (recurring or one-off) with account, payee, signed amount in currency units, recurrence and next date.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {},
    },
    async () =>
      runTool(async () => {
        const result = await client.runRead(async () => {
          const [accounts, categories, groups, payees, tags, schedules] = await Promise.all([
            api.getAccounts(),
            api.getCategories(),
            api.getCategoryGroups(),
            api.getPayees(),
            api.getTags(),
            api.getSchedules(),
          ]);
          const context = {
            accounts,
            categories,
            categoryGroups: groups,
            payees,
            tags,
            accountNames: new Map(accounts.map(a => [a.id, a.name])),
            categoryNames: new Map(categories.map(c => [c.id, c.name])),
            categoryGroupNames: new Map(groups.map(g => [g.id, g.name])),
            payeeNames: new Map(payees.map(p => [p.id, p.name])),
            transferPayeeIds: new Set(payees.filter(p => p.transfer_acct).map(p => p.id)),
          };
          return schedules.map(schedule => formatSchedule(schedule, context));
        });
        return jsonResult({ schedules: result });
      }),
  );

  server.registerTool(
    'preview_schedule_dates',
    {
      title: 'Preview schedule occurrence dates',
      description:
        'Return upcoming occurrence dates for an existing schedule using its recurrence (does not modify anything).',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        schedule: z.string().min(1).describe('Schedule name or id'),
        start: z.string().optional().describe('Start date YYYY-MM-DD (default today)'),
        end: z.string().optional().describe('End date YYYY-MM-DD'),
        count: z.number().int().min(1).max(100).optional().describe('Number of occurrences (default 6)'),
      },
    },
    async (args) =>
      runTool(async () => {
        const start = assertOptionalDate(args.start, 'start');
        const end = assertOptionalDate(args.end, 'end');
        const result = await client.runRead(async () => {
          const schedules = await api.getSchedules();
          const schedule = resolveSchedule(args.schedule, schedules);
          const dates = await api.getScheduleDates(
            schedule.date,
            {
              ...(start ? { start } : {}),
              ...(end ? { end } : {}),
              count: args.count ?? 6,
            },
          );
          return { schedule_id: schedule.id, schedule_name: schedule.name ?? null, dates };
        });
        return jsonResult(result);
      }),
  );

  const dateInputShape = {
    start_date: dateField,
    frequency: frequencyField.optional().describe('once, daily, weekly, monthly (default), yearly'),
    interval: z.number().int().min(1).optional(),
    end_mode: endModeField.optional().describe('never (default), after_n_occurrences, on_date'),
    end_occurrences: z.number().int().min(1).optional(),
    end_date: z.string().optional().describe('End date YYYY-MM-DD for end_mode=on_date'),
    skip_weekend: z.boolean().optional(),
    weekend_solve_mode: z.enum(['before', 'after']).optional(),
    patterns: z.array(patternField).optional(),
  };

  if (!readOnly) {
  server.registerTool(
    'create_schedule',
    {
      title: 'Create a scheduled transaction',
      description:
        'Create a recurring (or one-off) scheduled transaction, e.g. a loan payment. amount is signed in currency units (negative = payment/expense, positive = income). posts_transaction defaults to false (it will not auto-post without user action in Actual).',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        name: z.string().min(1).describe('Unique schedule name'),
        account: z.string().min(1).describe('Account name or id'),
        payee: z.string().min(1).describe('Payee name or id (created if missing and create_payee is not false)'),
        amount: z.number().describe('Signed amount in currency units (negative = payment)'),
        amount_op: z.enum(['is', 'isapprox']).optional().describe('Default is'),
        posts_transaction: z.boolean().optional().describe('Auto-post transactions (default false)'),
        create_payee: z.boolean().optional().describe('Create payee if missing (default true)'),
        ...dateInputShape,
      },
    },
    async (args) =>
      runTool(async () => {
        const scheduleDate = buildScheduleDate(args);
        const result = await client.runWrite(async () => {
          const [accounts, payees] = await Promise.all([api.getAccounts(), api.getPayees()]);
          const account = resolveAccount(args.account, accounts);
          const payee = await resolveOrCreatePayee(
            args.payee,
            payees,
            args.create_payee !== false,
          );
          const id = await api.createSchedule({
            name: args.name,
            posts_transaction: args.posts_transaction ?? false,
            account: account.id,
            payee: payee.id,
            amount: amountToCents(args.amount),
            amountOp: args.amount_op ?? 'is',
            date: scheduleDate,
          } as never);

          const schedules = await api.getSchedules();
          const created = schedules.find(schedule => schedule.id === id);
          return {
            id,
            name: args.name,
            account: account.name,
            payee: payee.name,
            payee_created: payee.created,
            amount: args.amount,
            amount_op: args.amount_op ?? 'is',
            date: scheduleDate,
            posts_transaction: args.posts_transaction ?? false,
            schedule: created ? formatSchedule(created, {
              accounts,
              categories: [],
              categoryGroups: [],
              payees,
              tags: [],
              accountNames: new Map(accounts.map(a => [a.id, a.name])),
              categoryNames: new Map(),
              categoryGroupNames: new Map(),
              payeeNames: new Map(payees.map(p => [p.id, p.name])),
              transferPayeeIds: new Set(),
            }) : null,
          };
        });
        return jsonResult({ created: result });
      }),
  );

  server.registerTool(
    'update_schedule',
    {
      title: 'Update a scheduled transaction',
      description:
        'Update fields of an existing schedule. To change recurrence provide start_date plus frequency/interval/end_mode as needed.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        schedule: z.string().min(1).describe('Schedule name or id'),
        name: z.string().min(1).optional(),
        account: z.string().optional(),
        payee: z.string().optional(),
        amount: z.number().optional().describe('Signed amount in currency units'),
        amount_op: z.enum(['is', 'isapprox']).optional(),
        posts_transaction: z.boolean().optional(),
        create_payee: z.boolean().optional(),
        start_date: z.string().optional(),
        frequency: frequencyField.optional(),
        interval: z.number().int().min(1).optional(),
        end_mode: endModeField.optional(),
        end_occurrences: z.number().int().min(1).optional(),
        end_date: z.string().optional(),
        skip_weekend: z.boolean().optional(),
        weekend_solve_mode: z.enum(['before', 'after']).optional(),
        patterns: z.array(patternField).optional(),
      },
    },
    async (args) =>
      runTool(async () => {
        const hasDateChange = [
          'start_date',
          'frequency',
          'interval',
          'end_mode',
          'end_occurrences',
          'end_date',
          'skip_weekend',
          'weekend_solve_mode',
          'patterns',
        ].some(key => (args as Record<string, unknown>)[key] !== undefined);
        if (hasDateChange && !args.start_date) {
          throw new Error('start_date is required when changing a schedule recurrence');
        }
        const scheduleDate = hasDateChange
          ? buildScheduleDate(args as ScheduleDateInput)
          : undefined;

        const result = await client.runWrite(async () => {
          const [accounts, payees, schedules] = await Promise.all([
            api.getAccounts(),
            api.getPayees(),
            api.getSchedules(),
          ]);
          const schedule = resolveSchedule(args.schedule, schedules);
          const fields: Record<string, unknown> = {};
          if (args.name !== undefined) fields.name = args.name;
          if (args.account !== undefined) {
            fields.account = resolveAccount(args.account, accounts).id;
          }
          if (args.payee !== undefined) {
            fields.payee = (
              await resolveOrCreatePayee(
                args.payee,
                payees,
                args.create_payee !== false,
              )
            ).id;
          }
          if (args.amount !== undefined) fields.amount = amountToCents(args.amount);
          if (args.amount_op !== undefined) fields.amountOp = args.amount_op;
          if (args.posts_transaction !== undefined) {
            fields.posts_transaction = args.posts_transaction;
          }
          if (scheduleDate !== undefined) fields.date = scheduleDate;
          if (Object.keys(fields).length === 0) {
            throw new Error('No schedule fields to update');
          }
          await api.updateSchedule(schedule.id, fields);
          return { id: schedule.id, updated_fields: Object.keys(fields) };
        });
        return jsonResult({ updated: result });
      }),
  );

  server.registerTool(
    'delete_schedule',
    {
      title: 'Delete a scheduled transaction',
      description:
        'Delete a schedule. Without confirm=true returns a preview and changes nothing; call again with confirm=true to delete.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        schedule: z.string().min(1).describe('Schedule name or id'),
        confirm: z.boolean().optional(),
      },
    },
    async (args) =>
      runTool(async () => {
        if (!args.confirm) {
          const preview = await client.runRead(async () => {
            const schedules = await api.getSchedules();
            const schedule = resolveSchedule(args.schedule, schedules);
            return {
              id: schedule.id,
              name: schedule.name ?? null,
              account_id: schedule.account ?? null,
              payee_id: schedule.payee ?? null,
              amount: typeof schedule.amount === 'number' ? centsToAmount(schedule.amount) : schedule.amount,
              amount_op: schedule.amountOp,
              date: schedule.date,
              next_date: schedule.next_date ?? null,
            };
          });
          return jsonResult({
            preview: true,
            message: 'Call delete_schedule again with confirm=true to delete this schedule.',
            schedule: preview,
          });
        }
        const deleted = await client.runWrite(async () => {
          const schedules = await api.getSchedules();
          const schedule = resolveSchedule(args.schedule, schedules);
          await api.deleteSchedule(schedule.id);
          return { id: schedule.id, name: schedule.name ?? null };
        });
        return jsonResult({ deleted });
      }),
  );
  }

  server.registerTool(
    'loan_summary',
    {
      title: 'Analyze a loan',
      description:
        'Analyze loan payments (by tag, payee, category, account and/or schedule): totals, average monthly payment, matching schedules, next occurrences, and an optional payoff projection from a remaining balance and annual interest rate.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        tag: z.string().optional().describe('Tag in transaction notes, e.g. pret-immo'),
        payee: z.string().optional().describe('Payee name or id'),
        category: z.string().optional().describe('Category name or id'),
        account: z.string().optional().describe('Account name or id'),
        schedule: z.string().optional().describe('Schedule name or id'),
        remaining_balance: z.number().positive().optional().describe('Remaining principal in currency units'),
        annual_interest_rate: z.number().min(0).optional().describe('Annual interest rate in percent, e.g. 2.5'),
        monthly_payment: z.number().positive().optional().describe('Monthly payment in currency units'),
      },
    },
    async (args) =>
      runTool(async () => {
        if (
          !args.tag &&
          !args.payee &&
          !args.category &&
          !args.account &&
          !args.schedule
        ) {
          throw new Error('Provide at least one of tag, payee, category, account or schedule');
        }
        const data = await client.withContextAndTransactions(async (context, transactions) => {
          const schedules = await api.getSchedules();
          const schedule = args.schedule ? resolveSchedule(args.schedule, schedules) : undefined;
          const account = args.account ? resolveAccount(args.account, context.accounts) : undefined;
          const category = args.category
            ? resolveCategory(args.category, context.categories)
            : undefined;
          const payee = args.payee ? resolvePayee(args.payee, context.payees) : undefined;
          const tag = args.tag?.replace(/^#+/, '');

          const accountId = account?.id;
          const categoryId = category?.id;
          const payeeId = payee?.id;

          const usingScheduleImplicitFilter =
            schedule &&
            !tag &&
            !accountId &&
            !categoryId &&
            !payeeId;

          const filtered = transactions.filter(transaction => {
            if (usingScheduleImplicitFilter) {
              if (schedule.account && transaction.account !== schedule.account) return false;
              if (schedule.payee && transaction.payee !== schedule.payee) return false;
              return true;
            }
            if (accountId && transaction.account !== accountId) return false;
            if (categoryId && transaction.category !== categoryId) return false;
            if (payeeId && transaction.payee !== payeeId) return false;
            if (tag && !parseTags(transaction.notes).includes(tag)) return false;
            return true;
          });

          const payments = filtered.filter(transaction => transaction.amount < 0);
          const totalPaid = payments.reduce(
            (sum, transaction) => sum + -centsToAmount(transaction.amount),
            0,
          );
          const activeMonths = new Set(payments.map(transaction => transaction.date.slice(0, 7)));
          const averageMonthlyPayment =
            activeMonths.size > 0 ? totalPaid / activeMonths.size : 0;
          const dates = filtered.map(transaction => transaction.date).toSorted();

          let matchingSchedules = schedule ? [schedule] : [];
          if (!schedule && (accountId || payeeId)) {
            matchingSchedules = schedules.filter(candidate => {
              if (accountId && candidate.account !== accountId) return false;
              if (payeeId && candidate.payee !== payeeId) return false;
              return true;
            });
          }

          const lookup = {
            ...context,
            accounts: context.accounts,
            categories: context.categories,
            categoryGroups: context.categoryGroups,
            payees: context.payees,
            tags: context.tags,
          };
          const formattedSchedules = [];
          for (const candidate of matchingSchedules) {
            const datesPreview = await api.getScheduleDates(candidate.date, { count: 3 });
            formattedSchedules.push({
              ...formatSchedule(candidate, lookup),
              next_occurrences: datesPreview,
            });
          }

          let projection: Record<string, unknown> | undefined;
          if (args.remaining_balance !== undefined) {
            const scheduleAmount =
              matchingSchedules.length === 1 && typeof matchingSchedules[0]!.amount === 'number'
                ? Math.abs(centsToAmount(matchingSchedules[0]!.amount))
                : undefined;
            const payment =
              args.monthly_payment ?? scheduleAmount ?? averageMonthlyPayment;
            if (!payment || payment <= 0) {
              throw new Error(
                'Unable to determine monthly_payment: pass monthly_payment or add a matching schedule',
              );
            }
            const annualRate = args.annual_interest_rate ?? 0;
            const monthlyRate = annualRate / 100 / 12;
            let balance = args.remaining_balance;
            let totalInterest = 0;
            let months = 0;
            while (balance > 0.005 && months < 1200) {
              const interest = balance * monthlyRate;
              if (monthlyRate > 0 && payment <= interest) {
                throw new Error(
                  `Monthly payment ${payment} does not cover monthly interest ${interest.toFixed(2)}`,
                );
              }
              balance = balance + interest - payment;
              if (balance < 0) balance = 0;
              totalInterest += interest;
              months += 1;
            }
            if (balance > 0.005) {
              throw new Error('Loan would take more than 100 years to repay with this payment');
            }
            projection = {
              remaining_balance: args.remaining_balance,
              annual_interest_rate_percent: annualRate,
              monthly_payment: Math.round(payment * 100) / 100,
              months_remaining: months,
              years_remaining: Math.round((months / 12) * 10) / 10,
              estimated_payoff_date: addMonths(today(), months),
              estimated_total_interest: Math.round(totalInterest * 100) / 100,
              estimated_total_remaining_payments:
                Math.round((args.remaining_balance + totalInterest) * 100) / 100,
            };
          }

          return {
            filters: {
              tag: tag ? `#${tag}` : null,
              payee: payee?.name ?? null,
              category: category?.name ?? null,
              account: account?.name ?? null,
              schedule: schedule?.name ?? schedule?.id ?? null,
            },
            transactions: {
              count: filtered.length,
              payment_count: payments.length,
              first_date: dates[0] ?? null,
              last_date: dates[dates.length - 1] ?? null,
              total_paid: Math.round(totalPaid * 100) / 100,
              active_months: activeMonths.size,
              average_monthly_payment: Math.round(averageMonthlyPayment * 100) / 100,
            },
            schedules: formattedSchedules,
            ...(projection ? { projection } : {}),
          };
        });
        return jsonResult(data);
      }),
  );
}
