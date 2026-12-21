import type { McpServer } from '@modelcontextprotocol/server';
import type { ActualClient } from '../actual/client.js';
import type { Config } from '../config.js';
import { registerCategoryTools } from './categories.js';
import { registerContextTools } from './context.js';
import { registerImportTools } from './import.js';
import { registerPayeeTools } from './payees.js';
import { registerRuleTools } from './rules.js';
import { registerScheduleTools } from './schedules.js';
import { registerTagTools } from './tags.js';
import { registerTransactionTools } from './transactions.js';

export function registerTools(
  server: McpServer,
  client: ActualClient,
  config: Config,
): void {
  registerContextTools(server, client);
  registerTransactionTools(server, client, config.readOnly);
  registerScheduleTools(server, client, config.readOnly);
  registerPayeeTools(server, client, config.readOnly, config.payeeIgnoreWords ?? []);
  if (!config.readOnly) {
    registerCategoryTools(server, client);
    registerImportTools(server, client, config);
    registerTagTools(server, client);
    registerRuleTools(server, client);
  }
}
