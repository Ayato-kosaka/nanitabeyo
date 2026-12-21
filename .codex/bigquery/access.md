# BigQuery Access

## How to reach BigQuery

Three routes. **Check for the MCP tools first** — where a session has them, there is nothing to
install and nothing to authenticate. When they are missing or refuse to sign in, go to the GitHub
Actions route below; it needs no credentials in the session at all.

### Route 1 — MCP tools (preferred where present)

- `mcp__Google_Cloud_BigQuery__execute_sql_readonly` — read-only queries (use this by default)
- `mcp__Google_Cloud_BigQuery__list_dataset_ids` / `list_table_ids` / `get_table_info` — shape discovery

### Route 2 — `bq-query.yml` on GitHub Actions (no credentials needed in the session)

`.github/workflows/bq-query.yml` runs one read-only query as the SA that actually holds READER on
`nanitabeyo_logs_prod` (`secrets.GCP_TRIAGE_SERVICE_ACCOUNT`, the same one `error-triage.yml` uses).
Dispatch it and read the result from the run's Artifact / Job Summary:

```bash
gh api -X POST repos/Ayato-kosaka/nanitabeyo/actions/workflows/bq-query.yml/dispatches \
  -H "Content-Type: application/json" \
  --input - <<'JSON'
{"ref":"main","inputs":{"sql":"SELECT COUNT(*) AS n FROM `food-scroll.nanitabeyo_logs_prod.run_googleapis_com_stdout` WHERE timestamp >= TIMESTAMP '2026-12-20 00:00:00+00' AND timestamp < TIMESTAMP '2026-12-21 00:00:00+00'"}}
JSON
```

It takes `sql` (inline) **or** `sql_file` (a path in the repo — prefer this for anything you will run
more than once, so the SQL is reviewable in git), plus `max_rows` and `dry_run`.

⚠️ **Write the time window as a literal — `TIMESTAMP '2026-12-20 00:00:00+00'`.** `CURRENT_TIMESTAMP()`,
`TIMESTAMP_SUB(...)`, the `TIMESTAMP('…')` function form and query parameters all stop the partition
filter from pruning, and the estimate jumps to a full-table scan (measured 2026-12-21: the same
1.39 GiB for a 3-day window as for an 8-day one, which the guard then refused). This is the same
reason `scripts/error-triage/bq.js` embeds literals via `toSqlTimestampLiteral()` instead of binding
parameters. When an estimate does not shrink as you narrow the window, the window is not pruning.

The cost rules below are **enforced in code**, not by convention: `scripts/error-triage/query.js`
calls `scripts/error-triage/bq.js`, so the same non-bypassable `maximumBytesBilled` and the same
dry-run-then-refuse guard that the triage pipeline uses apply here too. A query that dry-runs at or
above the limit **is never sent**, and the run exits 2 with the estimate. Writes are impossible
twice over: the SA has no write permission, and `query.js` rejects anything that is not a single
`SELECT` / `WITH` statement (pinned by `query.test.js`).

⚠️ Do **not** add a bytes-limit input to that workflow. A limit that the caller can set is not a
limit. Narrow the time window instead.

⚠️ `db-script-run.yml` cannot be used for this. Its SA (`feature-correction-writer@`) holds only
`bigquery.jobUser` plus `wikidata_food_graph`, and returns 403 on `nanitabeyo_logs_prod`
(measured 2026-10-04). **Do not propose widening that SA** — a working route already exists.

### Route 3 — the `bq` CLI

Fall back to the `bq` CLI only when neither of the above is available. The CLI is **not** installed in
every environment, and the paths below are specific to the Codex sandbox — verify them before relying
on them rather than assuming they exist:

```bash
export PATH=/home/ubuntu/.local/google-cloud-sdk/bin:$PATH
export GOOGLE_APPLICATION_CREDENTIALS=~/.config/service-account-key/food-scroll-2bc35f43cfea.json
bq query --use_legacy_sql=false --format=prettyjson 'select 1'
```

## Datasets

- `food-scroll.nanitabeyo_logs_dev` — the default for verifying and reviewing the development API
- `food-scroll.nanitabeyo_logs_prod` — production. Read-only, and only for questions that are
  actually about production

**Which one to use follows the question, not a blanket rule.** Verifying a change you just made to
the development API → `_dev`. Investigating a real user-facing incident or an auto-filed
`error-triage` issue → `_prod`, because the data only exists there. Never switch to `_prod` merely
because a query returned no rows in `_dev`.

The queries in `query-patterns.md` and `event-catalog.md` are written against `_prod` because they
came from incident investigations. Swap the dataset to `_dev` when the question is about the
development API.

## Codex Execution

In the Codex managed sandbox, `bq` and sometimes even simple shell commands may
fail before execution with namespace errors such as:

- `bwrap: No permissions to create a new namespace`
- `bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted`
- `gcloud not found but is required for authentication`

For BigQuery commands in Codex, run the command with escalated permissions from
the first attempt. Do not change the SQL to work around sandbox failures.

Use the same SQL with:

- `sandbox_permissions: "require_escalated"`
- a justification that says the command is read-only BigQuery access
- a reasonably scoped prefix rule such as `["bq", "query"]`

If `gcloud` is not found, ensure this path is exported and retry the same
command:

```bash
export PATH=/home/ubuntu/.local/google-cloud-sdk/bin:$PATH
```

## Query Format

Prefer:

```bash
bq query --use_legacy_sql=false --format=prettyjson '...'
```

Use `--dry_run` before any query that may scan a large amount of data:

```bash
bq query --use_legacy_sql=false --dry_run '...'
```

If dry run reports 1 GB or more processed bytes, ask the user before running the
actual query.
