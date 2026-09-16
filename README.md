# Menu Search Exercise

Restaurant search over a set of customer-uploaded menu files, for two tenants.

## Setup

```bash
npm ci
npm run warmup        # downloads the local embedding model into models/ (once)
docker compose up -d  # see "Infrastructure" below — you may not need all of it
```

## Commands

| Command | What it does |
| --- | --- |
| `npm run eval` | Scores `src/search.ts` against `seed/queries.jsonl`. Start here. |
| `npm run ingest` | Runs `src/ingest.ts`. |
| `npm run dev` | Starts the HTTP server on `PORT` (default 3000). |
| `npm run typecheck` | `tsc --noEmit`. |

## What is where

```
seed/menus/<tenant>/   menu files as customers uploaded them (CSV, DOCX, PDF)
seed/queries.jsonl     15 labelled queries with expected restaurants
seed/tenants.json      tenants, users, and the reference instant for "open now"
src/ingest.ts          stub — make the menus searchable
src/search.ts          stub — search(tenantId, userId, query) => Result[]
eval/run-eval.ts       the scoring harness; do not change what it measures
```

`search()` is the only function the harness calls. Everything else in the repo
is yours to restructure.

## Infrastructure

`docker-compose.yml` brings up a SQL database, several vector stores, a search
engine and a cache. **It contains more than this problem needs.** Start the
services your design actually uses:

```bash
docker compose up -d postgres   # just the database
docker compose up -d            # everything (needs ~6 GB of RAM)
docker compose ps               # what is healthy
docker compose down -v          # stop and wipe volumes
```

Connection strings are in `.env.example`.

## Notes

- Everything runs locally. No API keys, no network calls once `npm run warmup`
  has run once.
- The embedding model is cached in `models/` and loads offline.
- `seed/queries.jsonl` is the closest thing you have to a customer. Run
  `npm run eval` early and often.
