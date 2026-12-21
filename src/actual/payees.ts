export type PayeeLike = {
  id: string;
  name: string;
  transfer_acct?: string | null;
};

export type DuplicatePayee = {
  id: string;
  name: string;
  transaction_count: number;
};

export type PayeeDuplicateGroup = {
  normalized_name: string;
  suggested_target_id: string;
  suggested_target_name: string;
  total_transactions: number;
  payees: DuplicatePayee[];
};

export type NormalizePayeeOptions = {
  stripDates?: boolean;
  stripLongNumbers?: boolean;
  stripCurrencyCodes?: boolean;
  ignoreWords?: string[];
};

const CURRENCY_CODES = new Set([
  'EUR',
  'USD',
  'GBP',
  'CHF',
  'CAD',
  'AUD',
  'NZD',
  'JPY',
  'CNY',
  'SEK',
  'NOK',
  'DKK',
  'PLN',
  'CZK',
  'HUF',
  'RON',
  'BGN',
  'ZAR',
  'INR',
  'BRL',
  'MXN',
]);

function tokenize(value: string): string[] {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toUpperCase()
    .split(/\s+/)
    .filter(Boolean);
}

export function normalizePayeeName(
  name: string,
  options: NormalizePayeeOptions = {},
): string {
  let value = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (options.stripDates !== false) {
    value = value
      .replace(/\b\d{4}[./-]\d{1,2}[./-]\d{1,2}\b/g, ' ')
      .replace(/\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b/g, ' ')
      .replace(/\b(?:19|20)\d{6}\b/g, ' ');
  }
  if (options.stripLongNumbers !== false) {
    value = value.replace(/\b\d{4,}\b/g, ' ');
  }
  let tokens = tokenize(value);

  if (options.stripCurrencyCodes !== false) {
    tokens = tokens.filter(token => !CURRENCY_CODES.has(token));
  }

  for (const rawPhrase of options.ignoreWords ?? []) {
    const phrase = tokenize(rawPhrase);
    if (phrase.length === 0) continue;
    const filtered: string[] = [];
    for (let index = 0; index < tokens.length; ) {
      if (
        phrase.every((part, offset) => tokens[index + offset] === part)
      ) {
        index += phrase.length;
      } else {
        filtered.push(tokens[index]!);
        index += 1;
      }
    }
    tokens = filtered;
  }

  return tokens.join(' ');
}

export function findDuplicatePayees(
  payees: PayeeLike[],
  transactionCounts: Map<string, number>,
  normalizeOptions: NormalizePayeeOptions = {},
): PayeeDuplicateGroup[] {
  const groups = new Map<string, PayeeLike[]>();
  for (const payee of payees) {
    if (payee.transfer_acct) continue;
    const key = normalizePayeeName(payee.name, normalizeOptions);
    if (key.length < 3) continue;
    const list = groups.get(key) ?? [];
    list.push(payee);
    groups.set(key, list);
  }

  const duplicates: PayeeDuplicateGroup[] = [];
  for (const [key, members] of groups.entries()) {
    if (members.length < 2) continue;
    const enriched: DuplicatePayee[] = members
      .map(payee => ({
        id: payee.id,
        name: payee.name,
        transaction_count: transactionCounts.get(payee.id) ?? 0,
      }))
      .toSorted(
        (a, b) =>
          b.transaction_count - a.transaction_count ||
          a.name.length - b.name.length ||
          a.name.localeCompare(b.name),
      );
    const suggested = enriched[0]!;
    duplicates.push({
      normalized_name: key,
      suggested_target_id: suggested.id,
      suggested_target_name: suggested.name,
      total_transactions: enriched.reduce((sum, item) => sum + item.transaction_count, 0),
      payees: enriched,
    });
  }

  return duplicates.toSorted(
    (a, b) =>
      b.payees.length - a.payees.length ||
      b.total_transactions - a.total_transactions ||
      a.normalized_name.localeCompare(b.normalized_name),
  );
}
