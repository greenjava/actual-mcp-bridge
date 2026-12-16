#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ActualClient } from './actual/client.js';
import { loadConfig } from './config.js';
import { registerTools } from './tools/register.js';

const VERSION = '0.1.0';

async function main(): Promise<void> {
  const config = loadConfig();
  const client = new ActualClient(config);
  const server = new McpServer(
    {
      name: 'actual-mcp-bridge',
      version: VERSION,
    },
    {
      instructions:
        'MCP bridge to an Actual Budget server. Start with get_context to resolve account, category, payee, tag and schedule names/IDs. Amounts are decimal currency units (negative = expense, positive = income). Tags are #hashtags stored in transaction notes; use apply_tags to preserve notes. Destructive tools (delete_*) require confirm=true after a preview. Writes are serialized and synced to Actual after each change.',
    },
  );

  registerTools(server, client, config);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[actual-mcp-bridge] v${VERSION} ready (server=${config.serverUrl}, readOnly=${config.readOnly})`,
  );

  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    try {
      await client.shutdown();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void close());
  process.on('SIGTERM', () => void close());
}

main().catch(error => {
  console.error(
    `[actual-mcp-bridge] fatal: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});
