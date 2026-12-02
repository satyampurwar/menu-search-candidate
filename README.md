# Menu Search

A search bar over customer-uploaded restaurant menus. You pick a **restaurant
group (tenant)**, then ask anything about its menus: *"tacos under $5"*,
*"dinner for 2 under $30 per person"*, *"vegan lunch"*, *"coffee in Silver Lake
open now"*. The answer is retrieved with RAG over that tenant's menus only and
written by an LLM with citations back to the restaurants and dishes it used.

- **API**: NestJS 12 (Express 5), SSE streaming for answers, Swagger at `/docs`
- **Storage and retrieval**: one shared Postgres 16 with pgvector and pg_trgm, isolated by `tenant_id` and row-level security
- **Embeddings**: `openai/text-embedding-3-small` at 512 dimensions, through OpenRouter
- **Answers**: `openai/gpt-4.1-mini` through OpenRouter, falling back to `openai/gpt-4o-mini`
- **UI**: a static page in `public/` served by the same Nest app

The full design, with the reasoning behind each step, is in
[implementation.md](implementation.md).

## Prerequisites

- Node.js 20+ (tested on 24)
- Docker, for Postgres
- An [OpenRouter API key](https://openrouter.ai/keys). Ingestion costs well under $0.01, and each answer costs about $0.001.

## Run it

### 1. Install

```bash
npm ci
npm run warmup        # caches the OCR language data in models/ (used for the scanned PDF menu)
```

### 2. Configure

```bash
cp .env.example .env
```

Then edit `.env` and set `OPENROUTER_API_KEY=sk-or-...`. The other defaults work as they are.

If port 5432 is already used by a local Postgres, add `POSTGRES_PORT=5434` and
change both database URLs to that port:

```bash
POSTGRES_PORT=5434
DATABASE_URL=postgres://menu:menu@localhost:5434/menu
APP_DATABASE_URL=postgres://menu_app:menu_app@localhost:5434/menu
```

Set `PORT=3100` (or any free port) if 3000 is taken.

### 3. Start Postgres and create the schema

```bash
docker compose up -d postgres      # only Postgres is needed; the other services are unused
npm run migrate                    # tables, HNSW/GIN indexes, RLS policies, menu_app role
```

### 4. Ingest the seed menus

```bash
npm run ingest
```

This parses every CSV, DOCX and PDF file under `seed/menus/<tenant>/`. The scanned PDF is OCR'd. The step also repairs broken CSV rows and mojibake, dedupes restaurants, embeds each dish and a profile for each restaurant, and writes each tenant in one transaction. Expected output:

```
  loc_lumen/bahn-thai-menu.pdf: 1 restaurant(s), 7 item(s)
  loc_lumen/cafe-lumiere.docx: 1 restaurant(s), 7 item(s)
  loc_lumen/menu-export-q3.csv: 12 restaurant(s), 63 item(s)
  ...
  loc_meridian/marisol-oyster-bar.pdf: 1 restaurant(s), 6 item(s) [OCR]
```

Each tenant then reports how many restaurants and items it wrote and how many
chunks it embedded. Restaurants that appear in several files are merged, giving
15 for `loc_lumen` and 5 for `loc_meridian`.

Re-running is cheap: a tenant whose files have not changed is skipped, and an
unchanged chunk reuses its stored embedding. Use `npm run ingest -- --force`
to rebuild, or `-- --tenant=loc_lumen` to ingest a single tenant.

### 5. Start the app

```bash
npm run build && npm start         # or: npm run dev   (watch mode)
```

Open <http://localhost:3000> (or the `PORT` you set):

1. **Signed in as** defaults to `usr_demo`, which ingestion grants access to both tenants. Change it to `usr_alex` and you will only see *Meridian Eats*, which shows tenant scoping at work.
2. Pick a restaurant group from the dropdown, for example *Lumen Hospitality Group*.
3. Type a question or click an example chip, for example **dinner for 2 under $30 per person**.
4. Restaurant cards appear first. Each shows matched dishes with prices, open/closed status at the chosen time, the typical price of a main, and the source file. The answer then streams in above them. Clicking a citation chip such as `R2.d1` scrolls to and highlights that dish.
5. The **Evaluate "open now" at** setting defaults to the seed's reference time (Thu 12 Mar 2026, 7:30pm PT), so open-now answers are reproducible. Choose *Current time* to use the real clock.

![Search UI](docs/ui.png)

## Run it with Docker

Steps 1 to 5 run the app on the host. To run everything in containers instead,
you need only Docker and the `.env` file from step 2. Node is not needed on the
host. The app is not a service in `docker-compose.yml`, so Compose starts
Postgres, and the app image built from the `Dockerfile` joins the same Docker
network.

Inside that network Postgres is reachable as `postgres:5432`, whatever
`POSTGRES_PORT` you published on the host. The commands below override both
database URLs with `-e`, which take precedence over the values in `.env`.

```bash
# 1. Start Postgres and look up the Compose network it runs on
docker compose up -d --wait postgres   # --wait blocks until the healthcheck passes
NET=$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' "$(docker compose ps -q postgres)")

# 2. Build the app image
docker build -t menu-search .

# 3. Shared options: the .env file, in-network database URLs, and the OCR cache kept on the host
DB_ENV=(--env-file .env
  -e DATABASE_URL=postgres://menu:menu@postgres:5432/menu
  -e APP_DATABASE_URL=postgres://menu_app:menu_app@postgres:5432/menu
  -v "$PWD/models:/app/models")

# 4. One-off containers: schema, OCR data, then the seed menus
docker run --rm --network "$NET" "${DB_ENV[@]}" menu-search npm run migrate
docker run --rm --network "$NET" "${DB_ENV[@]}" menu-search npm run warmup
docker run --rm --network "$NET" "${DB_ENV[@]}" menu-search npm run ingest

# 5. Start the API and UI on http://localhost:3000
docker run -d --name menu-search --network "$NET" "${DB_ENV[@]}" -e PORT=3000 -p 3000:3000 menu-search
docker logs -f menu-search      # wait for "listening on http://localhost:3000"
```

The `DB_ENV=(...)` array is bash/zsh syntax. In other shells, repeat the
options on each `docker run` line. To publish the app on a different host
port, change only the left side, for example `-p 3100:3000`.

For example, ask for shrimp under $25 on the Meridian tenant from the running
container:

```bash
curl -s localhost:3000/api/search \
  -H 'x-user-id: usr_demo' -H 'content-type: application/json' \
  -d '{"tenantId":"loc_meridian","query":"shrimp under $25","at":"2026-03-12T19:30:00-07:00","limit":3}'
```

To run the terminal tools in the same image, use
`docker run --rm --network "$NET" "${DB_ENV[@]}" menu-search npm run ask -- loc_meridian "oysters"`.

Re-ingest with `npm run ingest -- --force` in the same way. To stop, run
`docker rm -f menu-search`, then `docker compose down`. Add `-v` to
`docker compose down` to also delete the database volume.

## Examples

All examples assume `PORT=3000`; replace it with your own port if you changed it.

### List the tenants a user can search

```bash
curl -s localhost:3000/api/tenants -H 'x-user-id: usr_demo'
```

```json
{"tenants":[
  {"id":"loc_lumen","name":"Lumen Hospitality Group","role":"demo","restaurantCount":15},
  {"id":"loc_meridian","name":"Meridian Eats","role":"demo","restaurantCount":5}]}
```

### Retrieval only (no LLM): dishes under a price

```bash
curl -s localhost:3000/api/search \
  -H 'x-user-id: usr_demo' -H 'content-type: application/json' \
  -d '{"tenantId":"loc_lumen","query":"tacos under $5","at":"2026-03-12T19:30:00-07:00","limit":3}'
```

Every dish returned costs at most $5:

```
Kogi Street Kitchen    Nopales Taco $3.50, Al Pastor Taco $3.75, Birria de Res Taco $4.50, Elote $5
Thip Isaan Noodle Bar  Sticky Rice $3, Thai Iced Coffee $5
Bahn Thai Kitchen      Steamed Jasmine Rice $3, Thai Iced Tea $5
```

### Ask with a cited answer: per-person budget (streams Server-Sent Events)

```bash
curl -N localhost:3000/api/ask \
  -H 'x-user-id: usr_demo' -H 'content-type: application/json' \
  -d '{"tenantId":"loc_lumen","query":"dinner for 2 under $30 per person","at":"2026-03-12T19:30:00-07:00"}'
```

The stream contains these events:

- `event: results` comes first and carries the ranked restaurants with their computed facts.
- Many `event: token` events follow as the answer is written.
- `event: done` comes last with the full answer, its citations, the model used and token usage:

```
For dinner for 2 under $30 per person, you have these options open at 7:30 PM:
- Café Lumière: Typical mains $29 each, estimated $58 for 2, fits budget. Cheapest dish: Tarte Tatin $16 [R1][R1.d2].
- Thip Isaan Noodle Bar: Typical mains $13 each, estimated $26 for 2, fits budget. ... [R2][R2.d1].
- Bahn Thai Kitchen: ... [R3][R3.d2].
...
```

Prices, budgets and open-now status are computed in SQL and TypeScript and handed to the model as facts, so it never does arithmetic itself.

### More questions to try

| Tenant | Question |
| --- | --- |
| `loc_lumen` | `$40 for 2 people` |
| `loc_lumen` | `drinks under $6` |
| `loc_lumen` | `vegan lunch` (choose the 12:30pm time in the UI) |
| `loc_lumen` | `a gentle meal after being unwell` |
| `loc_lumen` | `coffee in Silver Lake open now` |
| `loc_lumen` | `somewhere for a date night` |
| `loc_meridian` | `oysters` (this menu exists only as a scanned PDF) |
| `loc_meridian` | `$60 for 4 people` |
| `loc_meridian` | `do you have sushi?` (the answer says it is not on these menus) |

### Tenant isolation

```bash
# usr_alex belongs only to loc_meridian, so this returns 403
curl -s localhost:3000/api/search -H 'x-user-id: usr_alex' -H 'content-type: application/json' \
  -d '{"tenantId":"loc_lumen","query":"tacos"}'
```

### From the terminal, without the server

```bash
npm run query -- loc_lumen "dinner for 2 under \$30 per person"   # parsed constraints, ranking, facts
npm run query -- loc_meridian "oysters" --json                      # full retrieval JSON
npm run ask   -- loc_lumen "tacos under \$5"                        # retrieval + streamed LLM answer
```

### Re-ingest through the API

Set `ADMIN_TOKEN=some-secret` in `.env` and restart the server first.

```bash
curl -s -X POST localhost:3000/api/admin/ingest -H 'x-admin-token: some-secret' \
  -H 'content-type: application/json' -d '{"tenantId":"loc_lumen","force":true}'
```

## Commands

| Command | What it does |
| --- | --- |
| `npm run migrate` | Applies `db/migrations/*.sql` (each migration runs once) |
| `npm run ingest` | Parses, normalises, embeds and stores `seed/menus/**` |
| `npm run build` / `npm start` | Compiles with SWC and runs `dist/api/main.js` |
| `npm run dev` | Nest in watch mode |
| `npm run eval` | Scores `src/search.ts` against `seed/queries.jsonl` (recall@3, latency) |
| `npm run eval:qa` | Checks budget, price-cap, category, dietary, open-now and neighbourhood constraints (`eval/qa.jsonl`) |
| `npm test` | Unit tests: price/hours parsing, CSV repair, menu text, query parser, fusion |
| `npm run test:e2e` | Full Nest app against the ingested DB, with OpenRouter faked |
| `npm run query` / `npm run ask` | One query from the terminal, retrieval only or with an answer |
| `npm run typecheck` | `tsc --noEmit` |

Current results: `eval` gives recall@3 = 1.000 over 15 queries with no cross-tenant results (p50 about 10 ms with warm caches); `eval:qa` passes 10/10; unit tests 22/22; e2e 5/5.

## API

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `GET /api/tenants` | `x-user-id` | Tenants the user belongs to, for the dropdown |
| `POST /api/search` | `x-user-id` and membership | `{tenantId, query, at?, limit?}`, returns ranked restaurants, matched dishes and facts |
| `POST /api/ask` | `x-user-id` and membership | Same body; an SSE stream of `results`, `token`s, then `done` (answer and citations) |
| `POST /api/admin/ingest` | `x-admin-token` | Re-ingest all tenants or one (`{tenantId?, force?}`) |
| `GET /healthz` | none | Database, key and model status |
| `GET /docs` | none | Swagger UI |

`x-user-id` stands in for real authentication (a JWT in production); membership is checked against `tenant_users` on every request.

## What is where

```
seed/                       menus as uploaded, labelled queries, tenants and users
db/migrations/              schema, indexes, RLS policies, menu_app role
src/core/                   framework-free domain code (shared by the API, CLI tools and eval)
  ingest/                   discover -> parse (csv, docx, pdf, ocr) -> normalise -> embed -> write
  menu/                     price, hours, tags, neighbourhood and cuisine normalisers
  retrieval/                query parser, hybrid SQL lists, RRF fusion, facts
  llm/                      grounded prompt, OpenRouter streaming client, ask()
  embeddings/               OpenRouter embedder and query-embedding cache (LRU + Postgres)
  db/                       pools, withTenant() (read-only transaction with app.tenant_id set for RLS)
src/api/                    NestJS modules: tenants, search, ask (SSE), ingest, health
src/search.ts               search(tenantId, userId, query), the function the eval harness calls
src/ingest.ts               npm run ingest entry point
public/                     search bar UI (index.html, app.js, styles.css)
eval/                       run-eval.ts (unchanged harness), run-qa.ts and qa.jsonl
test/unit, test/e2e         node:test suites
tools/                      migrate, query, ask, warmup
```

## Troubleshooting

- **`password authentication failed` or `role "menu" does not exist`**: you are connecting to a different Postgres on the same port. Set `POSTGRES_PORT` as described in step 2, then run `docker compose up -d postgres` again.
- **`relation "restaurants" does not exist`**: run `npm run migrate`, then `npm run ingest`.
- **The API refuses to start with a dimensions mismatch**: `EMBEDDINGS_DIMENSIONS` must match the `vector(512)` columns. Change both together and re-ingest with `--force`.
- **Results say "keyword results only" / `degraded: true`**: the query embedding call failed or timed out, so search fell back to lexical, fuzzy and structured matching. Check `OPENROUTER_API_KEY` and your network.
- **`SELF_SIGNED_CERT_IN_CHAIN` / `fetch failed`**: a TLS-inspecting proxy or VPN (for example Cloudflare WARP or Zscaler) is re-signing HTTPS. Node does not read the macOS keychain by default; run with `NODE_OPTIONS=--use-system-ca` (Node 22.15+), or point `NODE_EXTRA_CA_CERTS` at the proxy's root certificate.
- **The answer panel shows "could not be generated"**: the LLM call failed, but the restaurant cards are still correct because they come from retrieval alone.
