import type { getBudgetMonth } from '@actual-app/api';
import { utils } from '@actual-app/api';
import type {
  APIAccountEntity,
  APICategoryEntity,
  APICategoryGroupEntity,
  APIPayeeEntity,
  APIScheduleEntity,
  APITagEntity,
} from '@actual-app/api/models';
import { parseTags } from './tags.js';

export type LocalTransaction = {
  id: string;
  account: string;
  date: string;
  amount: number;
  category?: string;
  payee?: string | null;
  notes?: string;
  cleared?: boolean;
  reconciled?: boolean;
  imported_id?: string;
  imported_payee?: string;
  transfer_id?: string;
  schedule?: string;
  parent_id?: string;
  is_parent?: boolean;
  is_child?: boolean;
};

export type FlatTransaction = LocalTransaction & {
  parent_id?: string;
  is_child?: boolean;
};

export type TransactableTransaction = LocalTransaction & {
  subtransactions?: TransactableTransaction[];
};

export type LookupContext = {
  accounts: APIAccountEntity[];
  categories: APICategoryEntity[];
  categoryGroups: APICategoryGroupEntity[];
  payees: APIPayeeEntity[];
  tags: APITagEntity[];
  accountNames: Map<string, string>;
  categoryNames: Map<string, string>;
  categoryGroupNames: Map<string, string>;
  payeeNames: Map<string, string>;
  transferPayeeIds: Set<string>;
};

export function centsToAmount(cents: number | null | undefined): number {
  if (cents == null) return 0;
  return utils.integerToAmount(cents);
}

export function amountToCents(amount: number): number {
  return utils.amountToInteger(amount);
}

export function buildLookupContext(
  accounts: APIAccountEntity[],
  categories: APICategoryEntity[],
  categoryGroups: APICategoryGroupEntity[],
  payees: APIPayeeEntity[],
  tags: APITagEntity[],
): LookupContext {
  const payeeNames = new Map<string, string>();
  const transferPayeeIds = new Set<string>();
  for (const payee of payees) {
    const displayName = payee.transfer_acct
      ? `Transfer: ${accounts.find(a => a.id === payee.transfer_acct)?.name ?? payee.name}`
      : payee.name;
    payeeNames.set(payee.id, displayName);
    if (payee.transfer_acct) transferPayeeIds.add(payee.id);
  }

  return {
    accounts,
    categories,
    categoryGroups,
    payees,
    tags,
    accountNames: new Map(accounts.map(a => [a.id, a.name])),
    categoryNames: new Map(categories.map(c => [c.id, c.name])),
    categoryGroupNames: new Map(categoryGroups.map(g => [g.id, g.name])),
    payeeNames,
    transferPayeeIds,
  };
}

export function flattenTransactions(
  transactions: TransactableTransaction[],
  accountId: string,
): FlatTransaction[] {
  const result: FlatTransaction[] = [];
  for (const transaction of transactions) {
    const children = transaction.subtransactions;
    const { subtransactions: _children, ...parent } = transaction;
    if (children && children.length > 0) {
      for (const child of children) {
        const { subtransactions: _unused, ...childRest } = child;
        result.push({
          ...childRest,
          account: child.account ?? accountId,
          parent_id: transaction.id,
          is_child: true,
        });
      }
    } else {
      result.push({
        ...parent,
        account: transaction.account ?? accountId,
      });
    }
  }
  return result;
}

export function sumAccountBalanceCents(
  transactions: TransactableTransaction[],
  accountId: string,
): number {
  return flattenTransactions(transactions, accountId).reduce(
    (sum, transaction) => sum + transaction.amount,
    0,
  );
}

export function formatTransaction(
  transaction: FlatTransaction,
  context: LookupContext,
): Record<string, unknown> {
  const notes = transaction.notes ?? '';
  return {
    id: transaction.id,
    date: transaction.date,
    account: context.accountNames.get(transaction.account) ?? transaction.account,
    account_id: transaction.account,
    payee: transaction.payee
      ? (context.payeeNames.get(transaction.payee) ?? transaction.payee)
      : null,
    payee_id: transaction.payee ?? null,
    category: transaction.category
      ? (context.categoryNames.get(transaction.category) ?? transaction.category)
      : null,
    category_id: transaction.category ?? null,
    amount: centsToAmount(transaction.amount),
    notes,
    tags: parseTags(notes),
    cleared: Boolean(transaction.cleared),
    schedule_id: transaction.schedule ?? null,
    imported_id: transaction.imported_id ?? null,
    ...(transaction.parent_id ? { parent_id: transaction.parent_id, is_split_child: true } : {}),
  };
}

export function formatSchedule(
  schedule: APIScheduleEntity,
  context: LookupContext,
): Record<string, unknown> {
  const rawAmount = schedule.amount;
  let amount: number | { min: number; max: number } | null = null;
  if (typeof rawAmount === 'number') {
    amount = centsToAmount(rawAmount);
  } else if (rawAmount && typeof rawAmount === 'object') {
    amount = {
      min: centsToAmount(rawAmount.num1),
      max: centsToAmount(rawAmount.num2),
    };
  }

  return {
    id: schedule.id,
    name: schedule.name ?? null,
    account: schedule.account
      ? (context.accountNames.get(schedule.account) ?? schedule.account)
      : null,
    account_id: schedule.account ?? null,
    payee: schedule.payee
      ? (context.payeeNames.get(schedule.payee) ?? schedule.payee)
      : null,
    payee_id: schedule.payee ?? null,
    amount,
    amount_op: schedule.amountOp,
    date: schedule.date,
    next_date: schedule.next_date ?? null,
    completed: Boolean(schedule.completed),
    posts_transaction: schedule.posts_transaction,
    rule_id: schedule.rule ?? null,
  };
}

export function formatCategoryGroup(group: APICategoryGroupEntity): Record<string, unknown> {
  return {
    id: group.id,
    name: group.name,
    is_income: Boolean(group.is_income),
    hidden: Boolean(group.hidden),
    categories: (group.categories ?? []).map(category => ({
      id: category.id,
      name: category.name,
      is_income: Boolean(category.is_income),
      hidden: Boolean(category.hidden),
    })),
  };
}

export function formatBudgetMonth(
  monthData: Awaited<ReturnType<typeof getBudgetMonth>>,
): Record<string, unknown> {
  return {
    month: monthData.month,
    incomeAvailable: centsToAmount(monthData.incomeAvailable),
    lastMonthOverspent: centsToAmount(monthData.lastMonthOverspent),
    forNextMonth: centsToAmount(monthData.forNextMonth),
    totalBudgeted: centsToAmount(monthData.totalBudgeted),
    toBudget: centsToAmount(monthData.toBudget),
    fromLastMonth: centsToAmount(monthData.fromLastMonth),
    totalIncome: centsToAmount(monthData.totalIncome),
    totalSpent: centsToAmount(monthData.totalSpent),
    totalBalance: centsToAmount(monthData.totalBalance),
    categoryGroups: monthData.categoryGroups.map(group => ({
      id: group.id,
      name: group.name,
      is_income: Boolean(group.is_income),
      hidden: Boolean(group.hidden),
      budgeted: group.budgeted != null ? centsToAmount(Number(group.budgeted)) : undefined,
      spent: group.spent != null ? centsToAmount(Number(group.spent)) : undefined,
      received: group.received != null ? centsToAmount(Number(group.received)) : undefined,
      balance: group.balance != null ? centsToAmount(Number(group.balance)) : undefined,
      categories: group.categories?.map(category => ({
        id: category.id,
        name: category.name,
        is_income: Boolean(category.is_income),
        hidden: Boolean(category.hidden),
        budgeted:
          category.budgeted != null ? centsToAmount(Number(category.budgeted)) : undefined,
        spent: category.spent != null ? centsToAmount(Number(category.spent)) : undefined,
        received:
          category.received != null ? centsToAmount(Number(category.received)) : undefined,
        balance:
          category.balance != null ? centsToAmount(Number(category.balance)) : undefined,
      })),
    })),
  };
}

export function today(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function startOfMonthsAgo(monthsBack: number, from = new Date()): string {
  const date = new Date(from.getFullYear(), from.getMonth() - monthsBack, 1);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}-01`;
}

export function addMonths(dateString: string, months: number): string {
  const [year, month, day] = dateString.split('-').map(Number);
  if (!year || !month || !day) return dateString;
  const date = new Date(Date.UTC(year, month - 1 + months, day));
  return date.toISOString().slice(0, 10);
}
