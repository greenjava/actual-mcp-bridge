# actual-mcp-bridge

Local MCP server (stdio) for [Actual Budget](https://actualbudget.org/). It connects an AI agent (OpenCode, Claude, Cursor, etc.) to a hosted Actual instance, including behind **OIDC/Pocket ID**, using an API key or a session token. No additional network exposure is required: OpenCode starts the server locally.

## Features

- **OIDC-compatible authentication**: per-budget API key (`ACTUAL_SESSION_TOKEN`, alias `ACTUAL_API_KEY`) or browser session token. Server password is also supported for non-OIDC instances.
- **Analysis**: transaction search, summaries by category/payee/account/month/tag, monthly income/expense summary, monthly budget overview, read-only ActualQL queries.
- **Organization**: categorization, payees, notes, categorization rules, tag management.
- **Tags/labels**: managed tags (`create_tag`, `update_tag`, `delete_tag`) and applying/removing `#tags` in transaction notes (`apply_tags`) without overwriting the rest of the notes.
- **Schedules & loans**: list, create, update and delete recurring or one-off schedules, preview occurrence dates, loan analysis with repayment projection.
- **Safety**: read-only mode (`ACTUAL_READ_ONLY=1`) that completely hides write tools, two-step deletions (preview + `confirm=true`), local cache created with `0700`, serialized writes synced to Actual.

## Requirements

- Node.js **22 or newer**
- An Actual Budget server ≥ 26.12 (per-budget API keys)
- A budget synced to the server (Sync ID)

## Installation

```bash
npm install
npm run build
```

Optionally, to make the `actual-mcp-bridge` command available everywhere:

```bash
npm link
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
| `ACTUAL_DATA_DIR` | no | Local budget cache (default: `$XDG_DATA_HOME/actual-mcp-bridge` or `~/.local/share/actual-mcp-bridge`) |
| `ACTUAL_READ_ONLY` | no | `1`/`true` to hide all write tools (default: `false`) |

\* `ACTUAL_SESSION_TOKEN` or `ACTUAL_PASSWORD` is required.

### Getting an Actual API key (recommended)

1. In Actual, open your budget → **Settings → General → Security → API keys**.
2. Click **Add key**, give it a name (e.g. `opencode`), and choose the required permissions (read-only first, then write access for tags and schedules).
3. Copy the key: it is shown only once. It can be revoked at any time.

If your OIDC instance does not accept an API key, you can also use the **session token** from your browser session: DevTools → **Application → IndexedDB → `actual` → `asyncStorage` → `user-token`. Note that this token grants full user access and is equivalent to a password.

Example with a `.env` file:

```bash
set -a; source .env; set +a
npm run verify
```

## OpenCode configuration

In `opencode.jsonc` (global or project):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "actual": {
        "type": "local",
        "command": ["actual-mcp-bridge"],
        "environment": {
          "ACTUAL_SERVER_URL": "https://actual.example.com",
          "ACTUAL_BUDGET_SYNC_ID": "{env:ACTUAL_BUDGET_SYNC_ID}",
          "ACTUAL_SESSION_TOKEN": "{env:ACTUAL_SESSION_TOKEN}",
          "ACTUAL_READ_ONLY": "0"
        }
      }
    }
  }
}
```

After running `npm link` (or installing the published package globally with `npm install -g actual-mcp-bridge`), use `"command": ["actual-mcp-bridge"]`. Export `ACTUAL_BUDGET_SYNC_ID` and `ACTUAL_SESSION_TOKEN` in your shell before starting OpenCode. If you prefer not to link/install globally, point `command` at your local `node` executable and `dist/index.js` path.

To start in read-only mode, set `"ACTUAL_READ_ONLY": "1"`: only the 11 read tools are registered.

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

### Write (hidden in read-only mode)

| Tool | Description |
|---|---|
| `apply_tags` | Add/remove `#tags` in transaction notes while preserving the rest of the notes. |
| `create_tag` / `update_tag` / `delete_tag` | Manage the tag catalog. Renaming rewrites `#old` to `#new` in transaction notes by default. |
| `update_transaction` | Update category, payee, notes, cleared flag, amount or date of one transaction. |
| `bulk_update_transactions` | Bulk update category, payee and/or cleared flag on 1 to 200 transactions. |
| `create_rule` / `delete_rule` | Create/delete categorization rules. |
| `create_schedule` / `update_schedule` / `delete_schedule` | Manage recurring or one-off scheduled transactions. |

### Conventions

- **Amounts**: decimal currency units (`-25.90` = expense, `25.90` = income). Conversion to integer cents is handled automatically.
- **Dates**: `YYYY-MM-DD`.
- **Tags**: stored in Actual as `#hashtag` in notes. Tags cannot contain whitespace or `#`. `##text` is ignored (Actual escape syntax).
- **Schedules**: `amount` is signed (negative for a payment/loan). `posts_transaction` defaults to `false`: the schedule is created without automatically posting transactions. `frequency`: `once`, `daily`, `weekly`, `monthly` (default), `yearly`.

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
- Data returned to the agent is sent to the model provider used by OpenCode.

## Development

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run verify   # requires Actual environment variables
```

## CI and releases

- The `CI` workflow runs lint, typecheck, tests and build on pushes and pull requests targeting `dev` and `main`.
- Pushing a tag matching `v*.*.*` (for example `v0.1.0`, matching `package.json` version) runs the `Release` workflow:
  - runs the CI checks;
  - generates release notes/changelog from commits since the previous tag;
  - publishes the package to the npm registry as `actual-mcp-bridge` with provenance, so consumers can use `npx -y actual-mcp-bridge`;
  - publishes the scoped package `@<owner>/actual-mcp-bridge` to GitHub Packages;
  - creates a GitHub Release with the generated changelog.
- Required GitHub configuration for the `Release` workflow:
  - for npmjs.org: either an `NPM_TOKEN` repository secret or npm Trusted Publishing configured for this repository and the `release.yml` workflow (interactive first publish required, see below);
  - for GitHub Packages: no extra secret is needed; the workflow uses the automatically provided `GITHUB_TOKEN` with `packages: write`;
  - the `CI` workflow (`lint` / `test`) needs no repository secrets or variables.

### First npm publish and Trusted Publishing

npm Trusted Publishing can only be configured once the package exists on npmjs.org, so the very first version must be published manually (interactive login with 2FA):

```bash
npm login
npm publish --access public
```

Then, on npmjs.com → package settings → **Trusted publishing**, add a GitHub Actions publisher with the repository, workflow filename `release.yml`, and allow `npm publish` (Direct publish) in addition to the default stage publish permission. Subsequent releases can then run from the tag workflow without any `NPM_TOKEN` secret. The release workflow uses Node 24 (npm CLI ≥ 11.5.1 required for OIDC) and injects `repository.url` dynamically for provenance matching.
- Installing the GitHub Packages copy with `npx` requires a `.npmrc` authenticated with a token having `read:packages`:
  ```ini
  @<owner>:registry=https://npm.pkg.github.com
  //npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
  ```
  then `npx -y @<owner>/actual-mcp-bridge`. The npmjs.org package is the simpler option for public `npx` use.

## License

MIT
