export type ImportFormat = 'auto' | 'csv' | 'tsv' | 'ofx';
export type DateFormat =
  | 'auto'
  | 'DD/MM/YYYY'
  | 'MM/DD/YYYY'
  | 'YYYY-MM-DD'
  | 'YYYYMMDD'
  | 'DD-MM-YYYY';
export type DecimalSeparator = 'auto' | ',' | '.';
export type ColumnSelector = string | number;

export type ColumnMapping = {
  date?: ColumnSelector;
  amount?: ColumnSelector;
  debit?: ColumnSelector;
  credit?: ColumnSelector;
  payee?: ColumnSelector;
  notes?: ColumnSelector;
  imported_id?: ColumnSelector;
};

export type ParseOptions = {
  format?: ImportFormat;
  delimiter?: string;
  encoding?: string;
  header_row?: number;
  date_format?: DateFormat;
  decimal_separator?: DecimalSeparator;
  columns?: ColumnMapping;
};

export type ParsedTransaction = {
  date: string;
  amount: number;
  payee: string;
  notes?: string;
  imported_id?: string;
  cleared?: boolean;
  category?: string;
};

export type ParseIssue = {
  row: number;
  message: string;
};

export type ParseResult = {
  format: 'csv' | 'tsv' | 'ofx' | 'structured';
  transactions: ParsedTransaction[];
  errors: ParseIssue[];
  warnings: string[];
  encoding?: string;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function assertIsoDate(value: string, field = 'date'): string {
  if (!DATE_RE.test(value)) {
    throw new Error(`${field} must use YYYY-MM-DD format, got "${value}"`);
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`${field} is not a valid calendar date: "${value}"`);
  }
  return value;
}

export function decodeText(
  buffer: Uint8Array,
  encoding?: string,
): { text: string; encoding: string } {
  const requested = encoding?.trim().toLowerCase();
  if (requested && requested !== 'auto') {
    const label = requested === 'latin1' ? 'windows-1252' : requested;
    return { text: new TextDecoder(label).decode(buffer), encoding: label };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buffer), encoding: 'utf-8' };
  } catch {
    return {
      text: new TextDecoder('windows-1252').decode(buffer),
      encoding: 'windows-1252',
    };
  }
}

export function parseImportContent(
  content: string,
  options: ParseOptions = {},
  filename?: string,
): ParseResult {
  const format = resolveFormat(content, filename, options.format ?? 'auto');
  if (format === 'ofx') {
    return parseOfx(content);
  }
  return parseDelimited(content, format, options);
}

export function resolveFormat(
  content: string,
  filename: string | undefined,
  requested: ImportFormat,
): 'csv' | 'tsv' | 'ofx' {
  if (requested !== 'auto') return requested;
  const extension = filename?.toLowerCase().split('.').pop() ?? '';
  const beginning = content.slice(0, 4096).trimStart();
  if (extension === 'ofx' || /^OFXHEADER:/i.test(beginning) || /<OFX[\s>]/i.test(beginning)) {
    return 'ofx';
  }
  if (extension === 'tsv') return 'tsv';
  if (extension === 'csv') return 'csv';
  const firstLine = content.split(/\r?\n/).find(line => line.trim() !== '') ?? '';
  if (firstLine.includes('\t')) return 'tsv';
  return 'csv';
}

function columnIndex(selector: ColumnSelector | undefined): number | undefined {
  return typeof selector === 'number' ? selector : undefined;
}

function parseDelimited(
  content: string,
  format: 'csv' | 'tsv',
  options: ParseOptions,
): ParseResult {
  const lines = content.split(/\r?\n/);
  const delimiter =
    options.delimiter ?? (format === 'tsv' ? '\t' : detectDelimiter(lines));
  const errors: ParseIssue[] = [];
  const warnings: string[] = [];

  let headerIndex: number;
  if (options.header_row !== undefined) {
    if (options.header_row === 0) {
      headerIndex = -1;
    } else {
      headerIndex = options.header_row - 1;
      if (headerIndex < 0 || headerIndex >= lines.length) {
        throw new Error(`header_row ${options.header_row} is outside the file`);
      }
      if (!lines.some((line, index) => index === headerIndex && line.trim() !== '')) {
        throw new Error(`header_row ${options.header_row} is empty`);
      }
    }
  } else {
    headerIndex = findHeaderRow(lines, delimiter);
  }

  const columns: ColumnMapping = { ...options.columns };
  if (headerIndex === -1) {
    if (Object.keys(columns).length === 0) {
      throw new Error(
        'No header row detected: set header_row=0 and provide explicit columns by index',
      );
    }
  } else {
    const headers = parseDelimitedLine(lines[headerIndex] ?? '', delimiter).map(value =>
      value.trim(),
    );
    autoMapColumns(headers, columns);
    resolveNamedColumns(columns, headers);
  }

  const dateIndex = columnIndex(columns.date);
  const amountIndex = columnIndex(columns.amount);
  const debitIndex = columnIndex(columns.debit);
  const creditIndex = columnIndex(columns.credit);
  const payeeIndex = columnIndex(columns.payee);
  const notesIndex = columnIndex(columns.notes);
  const importedIdIndex = columnIndex(columns.imported_id);

  if (dateIndex === undefined) {
    throw new Error('Missing date column: provide columns.date or a recognizable header');
  }
  if (amountIndex === undefined && debitIndex === undefined && creditIndex === undefined) {
    throw new Error(
      'Missing amount column: provide columns.amount (or columns.debit/columns.credit)',
    );
  }

  const requiredIndexes = [
    dateIndex,
    amountIndex,
    debitIndex,
    creditIndex,
    payeeIndex,
    notesIndex,
    importedIdIndex,
  ].filter((index): index is number => index !== undefined);
  if (requiredIndexes.some(index => index < 0)) {
    throw new Error('Column indexes are 0-based and cannot be negative');
  }

  const transactions: ParsedTransaction[] = [];
  const startRow = headerIndex + 1;
  for (let lineIndex = startRow; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex] ?? '';
    if (line.trim() === '') continue;
    const rowNumber = lineIndex + 1;
    const fields = parseDelimitedLine(line, delimiter).map(value => cleanText(value));
    if (requiredIndexes.some(index => index >= fields.length)) {
      errors.push({
        row: rowNumber,
        message: `Expected at least ${Math.max(...requiredIndexes) + 1} columns, got ${fields.length}`,
      });
      continue;
    }

    const rawDate = fields[dateIndex] ?? '';
    const date = parseDateValue(rawDate, options.date_format ?? 'auto');
    if (typeof date !== 'string') {
      errors.push({ row: rowNumber, message: date.error });
      continue;
    }

    let amount: number;
    if (amountIndex !== undefined) {
      const parsed = parseAmount(fields[amountIndex] ?? '', options.decimal_separator ?? 'auto');
      if (typeof parsed !== 'number') {
        errors.push({ row: rowNumber, message: parsed.error });
        continue;
      }
      amount = parsed;
    } else {
      let debit = 0;
      let credit = 0;
      if (debitIndex !== undefined) {
        const value = fields[debitIndex] ?? '';
        if (value !== '') {
          const parsed = parseAmount(value, options.decimal_separator ?? 'auto');
          if (typeof parsed !== 'number') {
            errors.push({ row: rowNumber, message: `debit: ${parsed.error}` });
            continue;
          }
          debit = Math.abs(parsed);
        }
      }
      if (creditIndex !== undefined) {
        const value = fields[creditIndex] ?? '';
        if (value !== '') {
          const parsed = parseAmount(value, options.decimal_separator ?? 'auto');
          if (typeof parsed !== 'number') {
            errors.push({ row: rowNumber, message: `credit: ${parsed.error}` });
            continue;
          }
          credit = Math.abs(parsed);
        }
      }
      amount = credit - debit;
    }

    const payee = (payeeIndex !== undefined ? fields[payeeIndex] : '') ?? '';
    const notes = (notesIndex !== undefined ? fields[notesIndex] : '') ?? '';
    const importedId = (importedIdIndex !== undefined ? fields[importedIdIndex] : '') ?? '';
    if (!payee && !notes) {
      errors.push({ row: rowNumber, message: 'Missing payee/description text' });
      continue;
    }

    const transaction: ParsedTransaction = {
      date,
      amount,
      payee: payee || notes,
    };
    if (notes && notes !== transaction.payee) transaction.notes = notes;
    if (importedId) transaction.imported_id = importedId;
    transactions.push(transaction);
  }

  if (transactions.length === 0 && errors.length === 0) {
    warnings.push('No transactions found in file');
  }
  if (headerIndex === -1) {
    warnings.push('No header row: parsed all non-empty rows with explicit column indexes');
  }

  return { format, transactions, errors, warnings };
}

function detectDelimiter(lines: string[]): string {
  const candidates = [';', '\t', ','];
  const sample = lines.filter(line => line.trim() !== '').slice(0, 40);
  let best = ';';
  let bestScore = 0;
  for (const candidate of candidates) {
    let matchingLines = 0;
    let occurrences = 0;
    for (const line of sample) {
      const count = line.split(candidate).length - 1;
      if (count > 0) {
        matchingLines++;
        occurrences += count;
      }
    }
    if (matchingLines === 0) continue;
    const score = matchingLines * 100 + occurrences;
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

function parseDelimitedLine(line: string, delimiter: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!;
    if (inQuotes) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          current += '"';
          index++;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"' && current.trim() === '') {
      current = '';
      inQuotes = true;
    } else if (char === delimiter) {
      fields.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  fields.push(current);
  return fields;
}

function normalizeHeader(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const COLUMN_ALIASES: Record<keyof ColumnMapping, string[]> = {
  date: ['date', 'date operation', 'date valeur', 'operation date', 'booking date', 'posted date', 'transaction date'],
  amount: ['montant', 'amount', 'sum', 'total', 'valeur'],
  debit: ['debit', 'withdrawal', 'retrait', 'sortie', 'depense'],
  credit: ['credit', 'deposit', 'versement', 'entree', 'recette'],
  payee: ['libelle', 'payee', 'description', 'name', 'beneficiaire', 'label', 'tiers', 'memo'],
  notes: ['notes', 'note', 'memo', 'commentaire', 'details', 'detail', 'reference'],
  imported_id: ['fitid', 'imported id', 'transaction id', 'operation id', 'id'],
};

function autoMapColumns(headers: string[], columns: ColumnMapping): void {
  const normalized = headers.map(normalizeHeader);
  for (const key of Object.keys(COLUMN_ALIASES) as (keyof ColumnMapping)[]) {
    if (columns[key] !== undefined) continue;
    const aliases = COLUMN_ALIASES[key];
    const index = normalized.findIndex(header =>
      aliases.some(alias => header === alias || header.startsWith(`${alias} `) || header.includes(alias)),
    );
    if (index !== -1) {
      columns[key] = index;
    }
  }
  // Some exports use a single Debit/Credit pair; prefer those over a missing
  // generic amount column only when no header field matched.
}

function resolveNamedColumns(columns: ColumnMapping, headers: string[]): void {
  const normalized = headers.map(normalizeHeader);
  for (const key of Object.keys(columns) as (keyof ColumnMapping)[]) {
    const selector = columns[key];
    if (selector === undefined || typeof selector === 'number') continue;
    const wanted = normalizeHeader(selector);
    const exactIndex = normalized.findIndex(header => header === wanted);
    if (exactIndex !== -1) {
      columns[key] = exactIndex;
      continue;
    }
    const partialIndex = normalized.findIndex(header => header.includes(wanted));
    if (partialIndex !== -1) {
      columns[key] = partialIndex;
      continue;
    }
    throw new Error(
      `Column "${selector}" not found in header ${JSON.stringify(headers)}`,
    );
  }
}

function findHeaderRow(lines: string[], delimiter: string): number {
  const limit = Math.min(lines.length, 100);
  for (let index = 0; index < limit; index++) {
    const line = lines[index] ?? '';
    if (line.trim() === '') continue;
    const fields = parseDelimitedLine(line, delimiter);
    if (fields.length < 2) continue;
    const headers = fields.map(normalizeHeader);
    const hasDate = headers.some(header =>
      COLUMN_ALIASES.date.some(alias => header === alias || header.includes(alias)),
    );
    const hasAmount = headers.some(header =>
      [...COLUMN_ALIASES.amount, ...COLUMN_ALIASES.debit, ...COLUMN_ALIASES.credit].some(
        alias => header === alias || header.startsWith(`${alias} `) || header.includes(alias),
      ),
    );
    if (hasDate && hasAmount) return index;
  }
  return -1;
}

function cleanText(value: string): string {
  return value
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseAmount(
  rawValue: string,
  decimalSeparator: DecimalSeparator = 'auto',
): number | { error: string } {
  const original = rawValue;
  let value = rawValue.trim();
  if (!value) return { error: `Missing amount in "${original}"` };
  let negative = false;
  if (/^\(.*\)$/.test(value)) {
    negative = true;
    value = value.slice(1, -1).trim();
  }
  value = value
    .replace(/[\s\u00a0\u202f]/g, '')
    .replace(/[€$£¥]/g, '')
    .replace(/^−/, '-');
  if (value.startsWith('-')) {
    negative = !negative;
    value = value.slice(1);
  } else if (value.startsWith('+')) {
    value = value.slice(1);
  }
  if (!/^[0-9.,]+$/.test(value)) {
    return { error: `Invalid amount "${original}"` };
  }

  let normalized: string;
  if (decimalSeparator === ',') {
    normalized = value.replace(/\./g, '').replace(',', '.');
  } else if (decimalSeparator === '.') {
    normalized = value.replace(/,/g, '');
  } else {
    const lastComma = value.lastIndexOf(',');
    const lastDot = value.lastIndexOf('.');
    if (lastComma !== -1 && lastDot !== -1) {
      if (lastComma > lastDot) {
        normalized = value.replace(/\./g, '').replace(',', '.');
      } else {
        normalized = value.replace(/,/g, '');
      }
    } else if (lastComma !== -1) {
      normalized = value.replace(/,/g, '.');
    } else {
      normalized = value;
    }
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return { error: `Invalid amount "${original}"` };
  const result = negative ? -parsed : parsed;
  return Math.round(result * 1e6) / 1e6;
}

export function parseDateValue(
  rawValue: string,
  format: DateFormat = 'auto',
): string | { error: string } {
  const trimmed = rawValue.trim();
  if (!trimmed) return { error: 'Missing date' };
  const value = trimmed.split(/[T ]/)[0] ?? trimmed;
  const separated = value.match(/^(\d{1,4})[/\-.](\d{1,2})[/\-.](\d{1,4})$/);
  if (separated) {
    const [, first, second, third] = separated;
    if (!first || !second || !third) return { error: `Invalid date "${rawValue}"` };
    let year: number;
    let month: number;
    let day: number;
    if (first.length === 4) {
      year = Number(first);
      month = Number(second);
      day = Number(third);
    } else {
      year = Number(third.length === 2 ? `20${third}` : third);
      const useMonthFirst = format === 'MM/DD/YYYY';
      if (useMonthFirst) {
        month = Number(first);
        day = Number(second);
      } else {
        day = Number(first);
        month = Number(second);
      }
    }
    return validateYmd(year, month, day, rawValue);
  }
  if (/^\d{8}$/.test(value)) {
    const year = Number(value.slice(0, 4));
    const month = Number(value.slice(4, 6));
    const day = Number(value.slice(6, 8));
    return validateYmd(year, month, day, rawValue);
  }
  return { error: `Unrecognized date format "${rawValue}"` };
}

function validateYmd(
  year: number,
  month: number,
  day: number,
  original: string,
): string | { error: string } {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return { error: `Invalid date "${original}"` };
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day
  ) {
    return { error: `Invalid calendar date "${original}"` };
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getOfxTag(block: string, tag: string): string | undefined {
  const match = block.match(new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i'));
  const value = match?.[1];
  return value === undefined ? undefined : decodeHtmlEntities(cleanText(value));
}

function parseOfx(content: string): ParseResult {
  const errors: ParseIssue[] = [];
  const warnings: string[] = [];
  const blocks = [...content.matchAll(/<STMTTRN>([\s\S]*?)<\/STMTTRN>/gi)];
  const transactions: ParsedTransaction[] = [];

  if (blocks.length === 0) {
    return {
      format: 'ofx',
      transactions: [],
      errors: [{ row: 0, message: 'No <STMTTRN> blocks found in OFX file' }],
      warnings,
    };
  }

  blocks.forEach((match, index) => {
    const block = match[1] ?? '';
    const row = index + 1;
    const rawDate = getOfxTag(block, 'DTPOSTED');
    if (!rawDate) {
      errors.push({ row, message: 'Missing DTPOSTED' });
      return;
    }
    const date = parseOFXDate(rawDate);
    if (typeof date !== 'string') {
      errors.push({ row, message: date.error });
      return;
    }
    const rawAmount = getOfxTag(block, 'TRNAMT');
    if (!rawAmount) {
      errors.push({ row, message: 'Missing TRNAMT' });
      return;
    }
    const amount = parseAmount(rawAmount, 'auto');
    if (typeof amount !== 'number') {
      errors.push({ row, message: amount.error });
      return;
    }
    const payee =
      getOfxTag(block, 'NAME') ||
      getOfxTag(block, 'PAYEE_NAME') ||
      getOfxTag(block, 'MEMO') ||
      getOfxTag(block, 'TRNTYPE') ||
      '';
    const memo = getOfxTag(block, 'MEMO') ?? '';
    if (!payee) {
      errors.push({ row, message: 'Missing NAME/MEMO in OFX transaction' });
      return;
    }
    const transaction: ParsedTransaction = { date, amount, payee };
    if (memo && memo !== payee) transaction.notes = memo;
    const fitid = getOfxTag(block, 'FITID');
    if (fitid) transaction.imported_id = fitid;
    transactions.push(transaction);
  });

  return { format: 'ofx', transactions, errors, warnings };
}

function parseOFXDate(rawValue: string): string | { error: string } {
  const digits = rawValue.replace(/\D/g, '');
  if (digits.length >= 8) {
    return validateYmd(
      Number(digits.slice(0, 4)),
      Number(digits.slice(4, 6)),
      Number(digits.slice(6, 8)),
      rawValue,
    );
  }
  return parseDateValue(rawValue, 'auto');
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}
