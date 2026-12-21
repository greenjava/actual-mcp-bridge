# actual-mcp-bridge

<p align="center">
  <a href="https://www.npmjs.com/package/actual-mcp-bridge"><img src="https://img.shields.io/npm/v/actual-mcp-bridge" alt="npm version"></a>
  <a href="https://m8ven.ai/mcp/greenjava/actual-mcp-bridge?s=readme"><img src="https://m8ven.ai/badge/mcp/greenjava/actual-mcp-bridge" alt="M8ven Score"></a>
</p>

Local MCP server (stdio) for [Actual Budget](https://actualbudget.org/). It connects any MCP-compatible AI client (Claude Desktop, Claude Code, Cursor, OpenCode, etc.) to a hosted Actual instance, including behind **OIDC/Pocket ID**, using an API key or a session token. No additional network exposure is required: the MCP client starts the server locally.

## Features

- **OIDC-compatible authentication**: per-budget API key (`ACTUAL_SESSION_TOKEN`, alias `ACTUAL_API_KEY`) or browser session token. Server password is also supported for non-OIDC instances.
- **Analysis**: transaction search, summaries by category/payee/account/month/tag, monthly income/expense summary, monthly budget overview, read-only ActualQL queries.
- **Organization**: categorization, payees (including duplicate detection and merging), notes, categorization rules, tag management.
- **Tags/labels**: managed tags (`create_tag`, `update_tag`, `delete_tag`) and applying/removing `#tags` in transaction notes (`apply_tags`) without overwriting the rest of the notes.
- **Schedules & loans**: list, create, update and delete recurring or one-off schedules, preview occurrence dates, loan analysis with repayment projection.
- **Safety**: read-only mode (`ACTUAL_READ_ONLY=1`) that completely hides write tools, two-step deletions (preview + `confirm=true`), local cache created with `0700`, serialized writes synced to Actual.

## Requirements

- Node.js **24 or newer**
- An Actual Budget server ≥ 26.12 (per-budget API keys)
- A budget synced to the server (Sync ID)

## Installation

No installation is required when using `npx`:

```bash
npx -y actual-mcp-bridge
```

Or install the package globally:

```bash
npm install -g actual-mcp-bridge
```

## Configuration

Environment variables:

| Variable | Required | Description |
|---|---|---|
| `ACTUAL_SERVER_URL` | yes | Actual server URL, e.g. `https://actual.example.com` |
| `ACTUAL_BUDGET_SYNC_ID` | yes | Budget Sync ID: Actual → Settings → Show advanced settings → Sync ID |
| `ACTUAL_SESSION_TOKEN` | yes* | Budget API key (recommended) or browser session token. `ACTUAL_API_KEY` is accepted as an alias. |
| `ACTUAL_PASSWORD` | yes* | Server password, only for instances without enforced OIDC |
| `ACTUAL_BUDGET_PASSWORD` | no | Budget encryption password if the budget is end-to-end encrypted |
| `ACTUAL_DATA_DIR` | no | Base local budget cache (default: `$XDG_DATA_HOME/actual-mcp-bridge` or `~/.local/share/actual-mcp-bridge`). When unset, each server process uses an isolated subdirectory to avoid concurrent MCP instances sharing a cache; when set explicitly, that directory is used as-is. |
| `ACTUAL_READ_ONLY` | no | `1`/`true` to hide all write tools (default: `false`) |
| `ACTUAL_IMPORT_DIR` | no | Optional directory restricting file paths accepted by `import_transactions` |
| `ACTUAL_PAYEE_IGNORE_WORDS` | no | Optional comma-separated words/phrases stripped by `find_duplicate_payees` |

\* `ACTUAL_SESSION_TOKEN` or `ACTUAL_PASSWORD` is required.

### Getting an Actual API key (recommended)

1. In Actual, open your budget → **Settings → General → Security → API keys**.
2. Click **Add key**, give it a name (e.g. `actual-mcp-bridge`), and choose the required permissions (read-only first, then write access for tags and schedules).
3. Copy the key: it is shown only once. It can be revoked at any time.

If your OIDC instance does not accept an API key, you can also use the **session token** from your browser session: DevTools → **Application → IndexedDB → `actual` → `asyncStorage` → `user-token`. Note that this token grants full user access and is equivalent to a password.

Example with a `.env` file:

```bash
set -a; source .env; set +a
npm run verify
```

## MCP client configuration

Configure your MCP client to start the server over stdio and pass the environment variables above. With `npx`, a minimal configuration looks like this (field names depend on the client, e.g. `mcpServers` for Claude Desktop/Cursor-style clients):

```jsonc
{
  "mcpServers": {
    "actual": {
      "command": "npx",
      "args": ["-y", "actual-mcp-bridge"],
      "env": {
        "ACTUAL_SERVER_URL": "https://actual.example.com",
        "ACTUAL_BUDGET_SYNC_ID": "<your-sync-id>",
        "ACTUAL_SESSION_TOKEN": "<your-api-key-or-session-token>",
        "ACTUAL_READ_ONLY": "0"
      }
    }
  }
}
```

If you installed the package globally, you can use `"command": "actual-mcp-bridge"` with no arguments instead. Keep credentials out of committed config files (use your client's environment-variable substitution or a secret store when available).

To start in read-only mode, set `ACTUAL_READ_ONLY` to `"1"`: only the 11 read tools are registered.

## MCP tools

### Read / analysis

| Tool | Description |
|---|---|
| `get_context` | Accounts with balances, category groups/categories, payees, tags, schedules. Call this first to resolve names and IDs. |
| `list_tags` | Managed tags with color/description and transaction count for each `#tag`. |
| `list_rules` | List categorization rules. |
| `search_transactions` | Search by account, dates, payee, category, tag, amount, uncategorized. |
| `summarize_spending` | Aggregate by category, payee, account, month or tag. |
| `monthly_summary` | Income, expenses and net per month. |
| `budget_overview` | Budgeted, spent and balance per category for a month (`YYYY-MM`). |
| `run_actualql` | Read-only ActualQL query (filter, select, group by, order by, limit). |
| `list_schedules` | List scheduled transactions. |
| `preview_schedule_dates` | Upcoming occurrence dates for a schedule. |
| `loan_summary` | Analyze loan payments and project repayment. |
| `list_payees` | List payees with transaction counts, optional name search and unused filter. |
| `find_duplicate_payees` | Detect duplicate payees by normalized names (dates/long numbers stripped, configurable ignore words) and suggest merge targets. |

### Write (hidden in read-only mode)

| Tool | Description |
|---|---|
| `apply_tags` | Add/remove `#tags` in transaction notes while preserving the rest of the notes. |
| `create_tag` / `update_tag` / `delete_tag` | Manage the tag catalog. Renaming rewrites `#old` to `#new` in transaction notes by default. |
| `update_transaction` | Update category, payee, notes, cleared flag, amount or date of one transaction. |
| `bulk_update_transactions` | Bulk update category, payee and/or cleared flag on 1 to 200 transactions. |
| `create_rule` / `delete_rule` | Create/delete categorization rules. |
| `create_category` / `update_category` / `delete_category` | Create, rename/move/hide or delete categories (optional `transfer_category`; deletion requires preview + `confirm=true`). |
| `create_category_group` / `update_category_group` / `delete_category_group` | Manage category groups (deletion requires preview + `confirm=true`). |
| `create_schedule` / `update_schedule` / `delete_schedule` | Manage recurring or one-off scheduled transactions. |
| `import_transactions` | Import transactions from structured data or CSV/TSV/OFX bank files (path or inline content), with auto-detected European/US formats, configurable column/date/amount mapping, preview via `dry_run=true` by default, Actual rules and deduplication. |
| `update_payee` | Rename a payee (non-transfer payees only, unique names enforced). |
| `merge_payees` | Merge source payees into a target payee with optional target rename (preview + `confirm=true`). |
| `delete_payee` | Delete an unused payee only when it has no transactions, schedules or rule references (preview + `confirm=true`). |

### Conventions

- **Amounts**: decimal currency units (`-25.90` = expense, `25.90` = income). Conversion to integer cents is handled automatically.
- **Dates**: `YYYY-MM-DD`.
- **Tags**: stored in Actual as `#hashtag` in notes. Tags cannot contain whitespace or `#`. `##text` is ignored (Actual escape syntax).
- **Schedules**: `amount` is signed (negative for a payment/loan). `posts_transaction` defaults to `false`: the schedule is created without automatically posting transactions. `frequency`: `once`, `daily`, `weekly`, `monthly` (default), `yearly`.

### Importing bank statements

`import_transactions` accepts either structured rows (`transactions`) or a CSV/TSV/OFX file (`file_path` or inline `content`). It auto-detects the format, common European encodings (UTF-8/windows-1252), delimiters, preamble rows, date formats and column names, and exposes overrides (`delimiter`, `encoding`, `header_row`, `date_format`, `decimal_separator`, `columns`) for other bank layouts.

- `dry_run` defaults to `true`: a preview is returned without writing to Actual. Call again with `dry_run: false` to import.
- Extraction is validated row by row; `skip_invalid: true` imports valid rows while reporting skipped ones.
- Actual rules and duplicate reconciliation are applied by the native import API; `default_cleared`, `reimport_deleted` and `payee_name_normalization` (`original` by default) are configurable.
- File paths can be restricted to a directory with `ACTUAL_IMPORT_DIR` (recommended).

## Example workflows

**Analyze spending**

```text
List my accounts and categories, then show my spending by category over the last 3 months.
Which 10 payees cost me the most this year?
```

**Tag and organize**

```text
Find the rent transactions from the last 12 months and add the #housing tag to them.
Create a rule: payee "Carrefour" → category "Groceries".
```

**Loans and schedules**

```text
Create the #mortgage tag, apply it to mortgage transactions from my checking account,
then create a monthly schedule "Mortgage" of -850 on the 5th of every month starting January 2026.
With 145000 remaining at 2.1% and 850/month, estimate the remaining term and total interest.
```

## Security and privacy

- The server runs locally over stdio and exposes no port.
- Credentials are read from the environment and never written to the cache.
- The local budget cache contains your data: it is created with `0700` permissions and lives outside the Git repository.
- Prefer a revocable API key and start with `ACTUAL_READ_ONLY=1` before enabling writes.
- Data returned to the agent is sent to the model provider configured in your MCP client.

## Development

```bash
npm install
npm run build
npm run lint
npm run typecheck
npm test
npm run verify   # requires Actual environment variables
```

During development, `npm link` can expose the local `actual-mcp-bridge` command; alternatively run `node dist/index.js` directly from a checkout.

## License

MIT
