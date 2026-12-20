import type { CallToolResult } from '@modelcontextprotocol/server';

export type ToolAnnotations = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
};

export function toolAnnotations(
  options: { readOnly?: boolean; destructive?: boolean; idempotent?: boolean } = {},
): ToolAnnotations {
  return {
    readOnlyHint: options.readOnly ?? false,
    destructiveHint: options.destructive ?? false,
    idempotentHint: options.idempotent ?? false,
    openWorldHint: false,
  };
}

export const READ_ONLY_TOOL_ANNOTATIONS = toolAnnotations({
  readOnly: true,
  idempotent: true,
});

export function jsonResult(data: unknown): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  };
}

export function textResult(text: string): CallToolResult {
  return {
    content: [{ type: 'text', text }],
  };
}

export function errorResult(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: 'text', text: `Error: ${message}` }],
  };
}

export async function runTool(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    return errorResult(error);
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function assertDate(value: string, field: string): string {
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

export function assertOptionalDate(value: string | undefined, field: string): string | undefined {
  return value === undefined ? undefined : assertDate(value, field);
}

export function monthString(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

const MONTH_RE = /^\d{4}-\d{2}$/;
export function assertMonth(value: string, field: string): string {
  if (!MONTH_RE.test(value)) {
    throw new Error(`${field} must use YYYY-MM format, got "${value}"`);
  }
  const [, month] = value.split('-').map(Number);
  if ((month ?? 0) < 1 || (month ?? 0) > 12) {
    throw new Error(`${field} has an invalid month: "${value}"`);
  }
  return value;
}
