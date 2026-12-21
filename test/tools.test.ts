import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { McpServer } from '@modelcontextprotocol/server';
import type { ActualClient } from '../src/actual/client.js';
import type { Config } from '../src/config.js';
import { registerTools } from '../src/tools/register.js';

const READ_ONLY_TOOLS = [
  'budget_overview',
  'find_duplicate_payees',
  'get_context',
  'list_payees',
  'list_rules',
  'list_schedules',
  'list_tags',
  'loan_summary',
  'monthly_summary',
  'preview_schedule_dates',
  'run_actualql',
  'search_transactions',
  'summarize_spending',
] as const;

// Hints: [readOnly, destructive, idempotent, openWorld]
const EXPECTED_HINTS: Record<string, [boolean, boolean, boolean, boolean]> = {
  get_context: [true, false, true, false],
  list_tags: [true, false, true, false],
  list_rules: [true, false, true, false],
  search_transactions: [true, false, true, false],
  summarize_spending: [true, false, true, false],
  monthly_summary: [true, false, true, false],
  budget_overview: [true, false, true, false],
  run_actualql: [true, false, true, false],
  list_schedules: [true, false, true, false],
  preview_schedule_dates: [true, false, true, false],
  loan_summary: [true, false, true, false],
  list_payees: [true, false, true, false],
  find_duplicate_payees: [true, false, true, false],
  create_category_group: [false, false, false, false],
  update_category_group: [false, false, true, false],
  delete_category_group: [false, true, true, false],
  create_category: [false, false, false, false],
  update_category: [false, false, true, false],
  delete_category: [false, true, true, false],
  import_transactions: [false, false, false, false],
  create_rule: [false, false, false, false],
  delete_rule: [false, true, true, false],
  create_schedule: [false, false, false, false],
  update_schedule: [false, false, true, false],
  delete_schedule: [false, true, true, false],
  create_tag: [false, false, false, false],
  update_tag: [false, false, true, false],
  delete_tag: [false, true, true, false],
  apply_tags: [false, false, true, false],
  update_transaction: [false, false, true, false],
  bulk_update_transactions: [false, false, true, false],
  update_payee: [false, false, true, false],
  merge_payees: [false, true, true, false],
  delete_payee: [false, true, true, false],
};

const baseConfig: Config = {
  serverUrl: 'https://actual.example.com',
  sessionToken: 'test-token',
  budgetSyncId: 'test-sync-id',
  dataDir: '/tmp/actual-mcp-bridge-test',
  dataDirExplicit: true,
  readOnly: false,
};

function captureTools(config: Config): Map<string, unknown> {
  const tools = new Map<string, unknown>();
  const fakeServer = {
    registerTool(name: string, toolConfig: { annotations?: unknown }) {
      tools.set(name, toolConfig.annotations);
    },
  };
  registerTools(
    fakeServer as unknown as McpServer,
    {} as ActualClient,
    config,
  );
  return tools;
}

function expectedAnnotations(hints: [boolean, boolean, boolean, boolean]) {
  const [readOnly, destructive, idempotent, openWorld] = hints;
  return {
    readOnlyHint: readOnly,
    destructiveHint: destructive,
    idempotentHint: idempotent,
    openWorldHint: openWorld,
  };
}

test('registers all 34 MCP tools with complete explicit boolean hints', () => {
  const tools = captureTools(baseConfig);
  assert.deepEqual([...tools.keys()].toSorted(), Object.keys(EXPECTED_HINTS).toSorted());
  assert.equal(tools.size, 34);
  for (const [name, hints] of Object.entries(EXPECTED_HINTS)) {
    const annotations = tools.get(name) as Record<string, unknown>;
    assert.deepEqual(annotations, expectedAnnotations(hints), `annotations for ${name}`);
    for (const key of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) {
      assert.equal(typeof annotations[key], 'boolean', `${name}.${key} must be a boolean`);
    }
  }
});

test('read-only mode only registers the 13 read tools', () => {
  const tools = captureTools({ ...baseConfig, readOnly: true });
  assert.deepEqual([...tools.keys()].toSorted(), [...READ_ONLY_TOOLS].toSorted());
  for (const name of READ_ONLY_TOOLS) {
    const annotations = tools.get(name) as Record<string, unknown>;
    assert.equal(annotations.readOnlyHint, true, `${name} should be read-only`);
  }
});
