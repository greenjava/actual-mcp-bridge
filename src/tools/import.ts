import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import * as api from '@actual-app/api';
import { resolveAccount, resolveCategory, type ActualClient } from '../actual/client.js';
import { amountToCents } from '../actual/format.js';
import type { Config } from '../config.js';
import {
  decodeText,
  parseDateValue,
  parseImportContent,
  type ParsedTransaction,
  type ParseOptions,
  type ParseResult,
} from '../importers/parse.js';
import { jsonResult, runTool } from './shared.js';

const MAX_IMPORT_FILE_BYTES = 20 * 1024 * 1024;
const MAX_IMPORT_ROWS = 5000;

const columnSelector = z.union([z.string(), z.number().int().min(0)]);

const structuredTransactionSchema = z.object({
  date: z.string().min(1).describe('Date (YYYY-MM-DD, or format set by date_format)'),
  amount: z.number().finite().describe('Signed amount in currency units (negative = expense)'),
  payee: z.string().optional().describe('Payee name (created/matched by Actual)'),
  notes: z.string().optional(),
  imported_id: z.string().optional().describe('Bank transaction id for deduplication'),
  cleared: z.boolean().optional(),
  category: z.string().optional().describe('Optional category name or id'),
});

function cleanText(value: string): string {
  return value
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function ensureInside(target: string, base: string): void {
  const rel = relative(base, target);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Import file must be inside ACTUAL_IMPORT_DIR (${base}); got ${target}`);
  }
}

function resolveImportPath(filePath: string, importDir: string | undefined): string {
  const resolved = resolve(filePath);
  if (importDir) {
    const root = resolve(importDir);
    ensureInside(resolved, root);
    try {
      ensureInside(realpathSync(resolved), realpathSync(root));
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Import file must be inside')) {
        throw error;
      }
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error;
      }
    }
  }
  return resolved;
}

function parseStructuredTransactions(
  items: z.infer<typeof structuredTransactionSchema>[],
  format: ParseOptions['date_format'],
): ParseResult {
  const transactions: ParsedTransaction[] = [];
  const errors: ParseResult['errors'] = [];
  items.forEach((item, index) => {
    const row = index + 1;
    const date = parseDateValue(item.date, format ?? 'auto');
    if (typeof date !== 'string') {
      errors.push({ row, message: date.error });
      return;
    }
    if (!Number.isFinite(item.amount)) {
      errors.push({ row, message: `Invalid amount for entry ${row}` });
      return;
    }
    const payee = cleanText(item.payee ?? '');
    const notes = cleanText(item.notes ?? '');
    if (!payee && !notes) {
      errors.push({ row, message: 'Missing payee or notes' });
      return;
    }
    const transaction: ParsedTransaction = {
      date,
      amount: item.amount,
      payee: payee || notes,
    };
    if (notes && notes !== transaction.payee) transaction.notes = notes;
    if (item.imported_id?.trim()) transaction.imported_id = item.imported_id.trim();
    if (item.cleared !== undefined) transaction.cleared = item.cleared;
    if (item.category?.trim()) transaction.category = item.category.trim();
    transactions.push(transaction);
  });
  return { format: 'structured', transactions, errors, warnings: [] };
}

export function registerImportTools(
  server: McpServer,
  client: ActualClient,
  config: Config,
): void {
  server.registerTool(
    'import_transactions',
    {
      title: 'Import bank transactions',
      description:
        'Import transactions into an Actual account from structured data or a CSV/TSV/OFX bank file (path or inline content). Supports French/European formats (semicolon, comma decimals, DD/MM/YYYY, preamble lines) and generic column mapping. Use dry_run=true (default) for a preview before calling again with dry_run=false. Actual rules and duplicate reconciliation are applied.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        account: z.string().min(1).describe('Target account name or id'),
        file_path: z
          .string()
          .optional()
          .describe('Path to a CSV/TSV/OFX file (restricted to ACTUAL_IMPORT_DIR when set)'),
        content: z.string().optional().describe('Inline CSV/TSV/OFX content'),
        transactions: z
          .array(structuredTransactionSchema)
          .optional()
          .describe('Structured transactions array (alternative to file_path/content)'),
        format: z.enum(['auto', 'csv', 'tsv', 'ofx']).optional().describe('Default auto'),
        delimiter: z.string().optional().describe('CSV/TSV delimiter; auto-detected by default'),
        encoding: z
          .string()
          .optional()
          .describe('File encoding for file_path, e.g. utf-8, windows-1252, latin1; auto by default'),
        header_row: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('1-based header row; 0 means no header (provide numeric columns)'),
        date_format: z
          .enum(['auto', 'DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'YYYYMMDD', 'DD-MM-YYYY'])
          .optional(),
        decimal_separator: z.enum(['auto', ',', '.']).optional(),
        columns: z
          .object({
            date: columnSelector.optional(),
            amount: columnSelector.optional(),
            debit: columnSelector.optional(),
            credit: columnSelector.optional(),
            payee: columnSelector.optional(),
            notes: columnSelector.optional(),
            imported_id: columnSelector.optional(),
          })
          .optional()
          .describe('Column mapping by header name or 0-based index (auto-detected by default)'),
        dry_run: z
          .boolean()
          .optional()
          .describe('Preview without writing to Actual (default true)'),
        skip_invalid: z
          .boolean()
          .optional()
          .describe('Skip unparseable rows instead of failing validation (default false)'),
        default_cleared: z
          .boolean()
          .optional()
          .describe('Mark imported rows cleared by default (default true)'),
        reimport_deleted: z
          .boolean()
          .optional()
          .describe('Allow reimporting deleted transactions (default false)'),
        payee_name_normalization: z
          .enum(['original', 'title-case'])
          .optional()
          .describe('Payee name normalization (default original)'),
      },
    },
    async (args) =>
      runTool(async () => {
        const sourceCount = [
          args.transactions !== undefined,
          args.file_path !== undefined,
          args.content !== undefined,
        ].filter(Boolean).length;
        if (sourceCount !== 1) {
          throw new Error('Provide exactly one source: transactions, file_path or content');
        }

        let parseResult: ParseResult;
        let source: Record<string, unknown>;
        if (args.transactions !== undefined) {
          parseResult = parseStructuredTransactions(args.transactions, args.date_format);
          source = { type: 'structured' };
        } else {
          let text: string;
          let resolvedPath: string | undefined;
          if (args.file_path !== undefined) {
            resolvedPath = resolveImportPath(args.file_path, config.importDir);
            const size = statSync(resolvedPath).size;
            if (size > MAX_IMPORT_FILE_BYTES) {
              throw new Error(
                `Import file is too large (${size} bytes; maximum ${MAX_IMPORT_FILE_BYTES})`,
              );
            }
            const decoded = decodeText(readFileSync(resolvedPath), args.encoding);
            text = decoded.text;
            source = {
              type: 'file',
              file_path: resolvedPath,
              encoding: decoded.encoding,
            };
          } else {
            text = args.content ?? '';
            source = { type: 'content' };
          }

          parseResult = parseImportContent(
            text,
            {
              format: args.format ?? 'auto',
              delimiter: args.delimiter,
              header_row: args.header_row,
              date_format: args.date_format ?? 'auto',
              decimal_separator: args.decimal_separator ?? 'auto',
              columns: args.columns,
            },
            resolvedPath ?? undefined,
          );
        }

        const warnings = [...parseResult.warnings];
        let transactions = parseResult.transactions;
        let errors = parseResult.errors;
        if (errors.length > 0 && args.skip_invalid) {
          warnings.push(`Skipped ${errors.length} invalid row(s)`);
          errors = [];
        }
        if (transactions.length > MAX_IMPORT_ROWS) {
          throw new Error(
            `Too many transactions (${transactions.length}; maximum ${MAX_IMPORT_ROWS})`,
          );
        }
        if (errors.length > 0 || transactions.length === 0) {
          return jsonResult({
            status: 'validation_failed',
            account: args.account,
            format: parseResult.format,
            source,
            parsed_count: transactions.length + parseResult.errors.length,
            valid_count: transactions.length,
            errors,
            warnings,
            ...(parseResult.errors.length > 5
              ? { all_errors: parseResult.errors.slice(0, 100) }
              : {}),
          });
        }

        const dryRun = args.dry_run ?? true;
        const importResult = await client.runWrite(async () => {
          const accounts = await api.getAccounts();
          const account = resolveAccount(args.account, accounts);
          const needsCategories = transactions.some(tx => tx.category !== undefined);
          const categories = needsCategories ? await api.getCategories() : [];
          const entities = transactions.map(tx => {
            const entity: Record<string, unknown> = {
              date: tx.date,
              amount: amountToCents(tx.amount),
              payee_name: tx.payee,
              imported_payee: tx.payee,
            };
            if (tx.notes) entity.notes = tx.notes;
            if (tx.imported_id) entity.imported_id = tx.imported_id;
            if (tx.cleared !== undefined) entity.cleared = tx.cleared;
            if (tx.category) entity.category = resolveCategory(tx.category, categories).id;
            return entity;
          });

          const result = await api.importTransactions(account.id, entities as never, {
            defaultCleared: args.default_cleared ?? true,
            dryRun,
            reimportDeleted: args.reimport_deleted ?? false,
            payeeNameNormalization: args.payee_name_normalization ?? 'original',
          });
          return { account, result };
        });

        const result = importResult.result as {
          errors?: Array<{ message: string }>;
          added?: string[];
          updated?: string[];
          updatedPreview?: unknown[];
        };
        const added = Array.isArray(result.added) ? result.added : [];
        const updated = Array.isArray(result.updated) ? result.updated : [];
        const updatedPreview = Array.isArray(result.updatedPreview)
          ? result.updatedPreview
          : [];
        const reconciliationErrors = Array.isArray(result.errors) ? result.errors : [];

        const dates = transactions.map(tx => tx.date).toSorted();
        const credits = round2(
          transactions.filter(tx => tx.amount > 0).reduce((sum, tx) => sum + tx.amount, 0),
        );
        const debits = round2(
          transactions.filter(tx => tx.amount < 0).reduce((sum, tx) => sum + -tx.amount, 0),
        );
        const net = round2(credits - debits);

        return jsonResult({
          status: dryRun ? 'preview' : 'imported',
          dry_run: dryRun,
          account: { id: importResult.account.id, name: importResult.account.name },
          format: parseResult.format,
          source,
          parsed_count: transactions.length,
          date_range: {
            from: dates[0] ?? null,
            to: dates[dates.length - 1] ?? null,
          },
          totals: { credits, debits, net },
          sample_transactions: transactions.slice(0, 10),
          warnings,
          reconciliation: {
            added_count: added.length,
            updated_count: updated.length,
            updated_preview_count: updatedPreview.length,
            errors: reconciliationErrors,
            ...(dryRun ? {} : { added_ids: added.slice(0, 100) }),
          },
          ...(dryRun
            ? {
                message:
                  'Preview only: nothing was written. Call import_transactions again with dry_run=false to import.',
              }
            : {}),
        });
      }),
  );
}
