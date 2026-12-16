import * as api from '@actual-app/api';
import { ActualClient } from './actual/client.js';
import { loadConfig } from './config.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const client = new ActualClient(config);
  try {
    const context = await client.runRead(async () => {
      const [accounts, categories, payees, tags, schedules, version] = await Promise.all([
        api.getAccounts(),
        api.getCategories({ hidden: true }),
        api.getPayees(),
        api.getTags(),
        api.getSchedules(),
        api.getServerVersion(),
      ]);
      return { accounts, categories, payees, tags, schedules, version };
    });
    console.log('Connection OK');
    console.log(`Server: ${config.serverUrl}`);
    console.log(`Read-only: ${config.readOnly}`);
    console.log(`Server version: ${JSON.stringify(context.version)}`);
    console.log(`Accounts: ${context.accounts.length}`);
    console.log(`Categories: ${context.categories.length}`);
    console.log(`Payees: ${context.payees.length}`);
    console.log(`Managed tags: ${context.tags.length}`);
    console.log(`Schedules: ${context.schedules.length}`);
  } finally {
    await client.shutdown();
  }
}

main().catch(error => {
  console.error(`Verification failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
