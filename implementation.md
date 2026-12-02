# Menu Search Bar with RAG: End-to-End Implementation Plan

## 0. Goal

Build a search bar where the user:

1. **Selects a restaurant group (tenant)** from a dropdown. The seed data has two: `loc_lumen` ("Lumen Hospitality Group", about 17 restaurants) and `loc_meridian` ("Meridian Eats", 5 restaurants).
2. **Asks a free-text question** about that tenant's menus, for example "pad see ew", "vegan lunch", "dishes under $10", "dinner for 2 under $60 per person", or "coffee and a pastry in Silver Lake, open right now".
3. Gets back **ranked restaurants with cited dishes**, plus a **natural-language answer** written by `openai/gpt-4.1-mini` through OpenRouter. The answer is grounded only in the retrieved menu data.

Retrieval is RAG-based and runs over a database built from `seed/menus/`.

---

## 1. Current Tech Stack (as found in the repo)

- **Language/runtime:** TypeScript 5.6 on Node >= 20, ESM (`"type": "module"`), run with `tsx`. There is no build step (`tsconfig.json` sets `noEmit`).
- **HTTP:** `express` 4 is a dependency. `npm run dev` points to `src/server.ts`, which **does not exist yet**.
- **Embeddings:** `@xenova/transformers` with the `Xenova/all-MiniLM-L6-v2` model (384 dimensions, quantized ONNX). It is vendored in `models/` and loads offline (`tools/warmup.ts`).
- **Parsers available:** `csv-parse`, `mammoth` (DOCX), `pdfjs-dist` (PDF text), `natural` (tokenizing and stemming).
- **Data stores (`docker-compose.yml`):**
  - Postgres 16 with **pgvector** and **pg_trgm** (`docker/postgres-init.sql`)
  - Qdrant, Chroma, OpenSearch, Redis. The README says these are deliberately more than the problem needs.
- **Clients installed:** `pg`, `@qdrant/js-client-rest`, `@opensearch-project/opensearch`, `ioredis`.
- **Evaluation:** `eval/run-eval.ts` calls `search(tenantId, userId, query, { at, limit })`, measures recall@3 over `seed/queries.jsonl` (15 queries), reports p50/p95 latency, and flags **cross-tenant leaks**.
- **Stubs:** `src/ingest.ts` (`ingestAll`) and `src/search.ts` (`search`) are empty. There is no frontend.

### Stack decisions in this plan

| Layer | Choice | Replaces |
| --- | --- | --- |
| API control plane | **NestJS 10** (Express adapter), built with **SWC** | Plain Express (`src/server.ts` was planned but never existed) |
| Embeddings | **`openai/text-embedding-3-small` at 512 dimensions**, called through OpenRouter's OpenAI-compatible `/embeddings` endpoint | Local `Xenova/all-MiniLM-L6-v2` (384 dimensions) |
| Answer generation | **`openai/gpt-4.1-mini`** through OpenRouter `/chat/completions`, streamed | Not chosen before |
| Database | Postgres 16 + pgvector + pg_trgm (unchanged) | n/a |

Section 2.5 gives the reason for each choice.

### What the seed data actually looks like (this drives the ingestion design)

- `loc_lumen/menu-export-q3.csv`: a clean CSV with many restaurants. Price formats vary (`$4.50`, `18`, `14.00 USD`), and so do hours (`11am-10pm`, `Mon-Fri 11-10`, `11:30-22:30 daily`, `5pm-1am`).
- `loc_lumen/*.pdf` (Bella Nonna's, Bahn Thai): text PDFs laid out as `Dish .... price`. Bella Nonna's also appears in the CSV under a slightly different name and address, so it must be **deduplicated**.
- `loc_lumen/*.docx` (Café Lumière, Green Fig Deli): free text. Prices look like `32 + tax`. Green Fig has **no hours**.
- `loc_meridian/silverlake-ramen-export.csv`: has a preamble line, a footer line, and **one row with unquoted commas** (the column count is broken).
- `loc_meridian/chinatown-venues.csv`: a clean CSV.
- `loc_meridian/marisol-oyster-bar.pdf`: an **image-only scanned PDF** with no text layer. It **needs OCR**, and `q15 "oysters"` depends on it.

---

## 2. Key Decision: One Database per Restaurant/Tenant, or One Shared Database?

**Recommendation: a single shared Postgres database (pgvector) with a shared schema. Every row carries a `tenant_id` (and a `restaurant_id`), tenant isolation is enforced by Row-Level Security (RLS), and partitioning by `tenant_id` is added once data grows.** This is the standard "pooled" multi-tenant model. There is an escape hatch for moving very large tenants out later (section 2.3).

### 2.1 Why not one database per restaurant or tenant

- **Operational cost grows linearly.** Every new restaurant would mean provisioning a database, running migrations, managing connection pools, taking backups, and monitoring. At 1,000 restaurants you would be running 1,000 migrations and 1,000 pools, and Postgres connections are expensive (about 10 MB per backend).
- **Menus are tiny.** One restaurant is about 5 to 50 dishes. A separate database or vector index per restaurant would be mostly overhead, and an ANN index over 20 vectors is pointless.
- **Cross-restaurant search is the core feature.** "Cheap noodles" ranks *across* all of a tenant's restaurants. With one database per restaurant, every query would fan out to N databases and merge the results in application code, which is slow and complicated.
- **Schema changes stay atomic.** Adding a column such as `allergens` is a single migration, not N migrations that can drift apart.

### 2.2 Why a shared database is still safe and scalable

- **Isolation:** every query is scoped by `tenant_id`. **RLS** (`USING (tenant_id = current_setting('app.tenant_id'))`) adds a second layer at the database, so even an application bug that forgets the `WHERE` clause cannot leak another tenant's data. The eval harness explicitly penalizes leaks.
- **Performance:** composite B-tree indexes lead with `tenant_id`. The pgvector HNSW index is combined with a tenant filter (pgvector >= 0.8 iterative index scans keep recall high under filters).
- **Growth path:** when `menu_items` passes roughly 10M rows, switch to declarative **`PARTITION BY HASH (tenant_id)`** (or `LIST` for large tenants). Queries prune to a single partition, and indexes stay small.

### 2.3 Escape hatch (hybrid "pool + silo")

If one enterprise tenant ever needs physical isolation or a different SLA, move it to its own partition, schema, or database. A `tenants.storage_location` column lets the data-access layer route that tenant without changing application logic. This keeps the default cheap while still allowing a silo when a contract requires one.

### 2.4 Why Postgres + pgvector instead of Qdrant, Chroma, or OpenSearch

- Questions like "dishes under $10", "$30 per person", or "open now" are **structured filters and arithmetic**. That is SQL work, not vector work. Postgres holds both the structured menu data and the embeddings, so there is **one source of truth and no dual-write consistency problem**.
- Postgres already provides **hybrid search**: vectors (pgvector), full-text search (`tsvector`), and fuzzy name matching (`pg_trgm`). That is enough for "Nonnas" against "Bella Nonna's Trattoria" and for rare dish names like "tom kha".
- Fewer moving parts: only `docker compose up -d postgres` is needed (about 200 MB of RAM instead of about 6 GB).
- Later migration: if vector volume reaches hundreds of millions, the embedding table can move to Qdrant (with a payload filter on `tenant_id`) behind the same retrieval interface.

### 2.5 Framework and model decisions

**NestJS as the API control plane**

- **Why:** the backend is expected to grow beyond search, into menu upload, ingestion jobs, admin, tenant management, and auth. NestJS gives that growth a fixed structure from the start:
  - **Modules** split the code by domain.
  - **Guards** enforce tenant authorization in one place instead of in every route.
  - **Pipes** validate request bodies.
  - **Interceptors** handle logging and timing.
  - **DI** makes it easy to swap providers in tests (for example a fake LLM or fake embedder).
  - **`@nestjs/swagger`** generates OpenAPI docs.
- **Express adapter:** NestJS runs on Express under the hood, so the existing `express` dependency and its middleware ecosystem still apply.
- **Build with SWC, not `tsx`:** NestJS DI relies on `emitDecoratorMetadata`, which `tsx`/esbuild cannot emit. The API is therefore built and run with `@nestjs/cli` using the SWC builder (`nest start --watch -b swc`), with `.swcrc` setting `legacyDecorator: true` and `decoratorMetadata: true`. SWC keeps rebuilds near-instant, so the dev loop stays as fast as `tsx`.
- **The domain layer stays independent of NestJS:** `src/core/` (ingest, retrieval, llm, embeddings) is plain TypeScript with no Nest imports. Nest providers are thin wrappers around it. This keeps `npm run eval` and `npm run ingest` on `tsx`, makes the core unit-testable without booting Nest, and allows a different transport (worker, CLI, gRPC) to reuse the same logic.

**`text-embedding-3-small` at 512 dimensions through OpenRouter**

- **Why this model:** it is much stronger than MiniLM on rare and foreign dish names ("pad see ew", "cacio e pepe", "tsukemen") and on intent queries ("a gentle meal after being unwell", "date night"). It also costs very little: about $0.02 per million tokens, so the whole seed corpus costs fractions of a cent to embed.
- **Why 512 dimensions:** the model is Matryoshka-trained, so truncating to 512 keeps nearly all retrieval quality. Compared with 1536, it uses 3 times less storage and makes HNSW indexes and distance math faster. Even at millions of dishes the index stays small enough to fit in RAM.
- **Why through OpenRouter:** one key and one base URL serve both embeddings and chat. The client is the OpenAI-compatible `POST {OPENROUTER_BASE_URL}/embeddings` with `{ model, input: string[], dimensions: 512 }`.
  - **Verify before implementing:** check that OpenRouter currently serves `openai/text-embedding-3-small` and passes `dimensions` through.
  - **If `dimensions` is ignored:** truncate the returned vector to its first 512 values and L2-normalize it again on the client. This is valid for Matryoshka models.
  - **If the model is unavailable on OpenRouter:** point `EMBEDDINGS_BASE_URL` at `https://api.openai.com/v1`. The request shape is identical, so no code changes.
- **Trade-off:** retrieval now needs the network.
  - **Cost:** every query makes one embedding call, about 100 to 250 ms. This is mitigated by an in-process LRU cache plus an optional Redis cache for query embeddings, keyed by `(model, dimensions, normalized query)`.
  - **Failure handling:** if the embedding call fails, retrieval falls back to lexical and structured search only, so search degrades gracefully instead of breaking.
  - **README:** `npm run eval` now needs `OPENROUTER_API_KEY`, which breaks the README's "no network calls" note. The README is updated to say so.

**`openai/gpt-4.1-mini` for answer generation through OpenRouter**

- **Why:** low time to first token and strong instruction following, which keeps it to "only use the context, cite every claim, never invent prices". It handles short structured contexts (about 2 to 3k tokens) well. It is also cheap: about $0.40 per million input tokens and $1.60 per million output tokens, so about $0.001 per question.
- **Why not a bigger model:** budget arithmetic and price filtering are done in code (section 6, step 5), so the model only phrases verified facts. A larger model would add latency and cost without improving correctness.
- **Resilience:** use OpenRouter's `models` fallback array (for example `["openai/gpt-4.1-mini", "openai/gpt-4o-mini"]`). OpenRouter then fails over automatically if the primary model or its provider is down.

---

## 3. Target Architecture

```mermaid
flowchart LR
  subgraph client [Browser]
    UI["Search bar: tenant dropdown + query box"]
  end
  subgraph api [NestJS API control plane]
    Ctrl["Controllers: TenantsController, SearchController, AskController"]
    Guard["TenantAccessGuard"]
    QP["QueryParserService: price, budget, open-now, diet, area"]
    Retr["RetrievalService: vector + FTS + trigram + SQL filters"]
    Agg["Fusion + restaurant aggregation + FactsService"]
    LLM["AnswerService: gpt-4.1-mini, grounded with citations"]
    EmbQ["EmbeddingsService + query cache"]
  end
  subgraph data [Postgres + pgvector]
    DB[("tenants, restaurants, menu_items, vector 512")]
  end
  subgraph ingest [Ingestion CLI]
    Parse["Parse CSV, DOCX, PDF, OCR"]
    Norm["Normalize + dedupe + tag"]
    Emb["Batch embed: text-embedding-3-small 512d"]
  end
  subgraph openrouter [OpenRouter API]
    OREmb["/embeddings"]
    ORChat["/chat/completions"]
  end
  Seed["seed/menus/tenant/*"] --> Parse --> Norm --> Emb --> DB
  Emb --> OREmb
  UI --> Ctrl --> Guard --> QP --> EmbQ --> OREmb
  QP --> Retr --> DB
  Retr --> Agg --> LLM --> ORChat
  Agg --> Ctrl
  LLM --> Ctrl --> UI
```

**Why this split:** ingestion is batch work that runs once per menu upload, while queries are online and latency-sensitive. Ranking is deterministic: the embedding model returns the same vector for the same text, and fusion and filters are code. The LLM is used **only to write the final answer** and is never on the ranking path, so the recall@3 measured by `npm run eval` reflects retrieval quality alone.

---

## 4. Database Schema

Migration file: `db/migrations/001_init.sql`, run by a new `npm run migrate`.
**Why a migration file instead of `docker/postgres-init.sql`:** the init script only runs on an *empty* volume. Migrations can be re-applied and versioned.

```mermaid
erDiagram
  tenants ||--o{ tenant_users : has
  tenants ||--o{ source_documents : uploads
  tenants ||--o{ restaurants : owns
  restaurants ||--o{ menu_items : lists
  source_documents ||--o{ menu_items : cites
  tenants {
    text id PK
    text name
    text timezone
  }
  tenant_users {
    text tenant_id FK
    text user_id
  }
  source_documents {
    uuid id PK
    text tenant_id FK
    text path
    text format
    text sha256
    timestamptz ingested_at
  }
  restaurants {
    uuid id PK
    text tenant_id FK
    text name
    text name_norm
    text address
    text neighborhood
    text hours_raw
    jsonb hours
    text_array tags
    int typical_pp_cents
    vector profile_embedding
  }
  menu_items {
    uuid id PK
    text tenant_id FK
    uuid restaurant_id FK
    uuid source_document_id FK
    text name
    text description
    int price_cents
    text category
    text_array dietary
    tsvector tsv
    vector embedding
  }
```

Key details, each with its reason:

- **`tenant_id` on every table, including child tables.** This makes RLS policies and partition pruning possible without joins.
- **`UNIQUE (tenant_id, name_norm)` on `restaurants`.** This deduplicates the same restaurant across files (Bella Nonna's appears in both the CSV and the PDF).
- **`price_cents INT`.** Integer cents give exact comparisons for "under $5" with no float rounding.
- **`hours JSONB`** in the form `{ "mon": [["11:00","22:00"]], ... }`. Structured hours make "open now" a deterministic check. `hours_raw` is kept for display and citations.
- **`dietary TEXT[]`** (`vegan`, `vegetarian`, `spicy`, `cold`, `mild`, `light`). Values are extracted from descriptions such as "Vegan." and "Spicy." so they can be used as hard filters.
- **`category`** (`main`, `side`, `drink`, `dessert`). Required for meaningful per-person budgets, so a $3 rice side doesn't count as a meal.
- **`tsv` generated column** with a GIN index, plus a **trigram GIN index on `name`/`restaurants.name`.** These provide lexical recall for rare dish names and partial restaurant names.
- **`embedding vector(512)`** with an HNSW index (`vector_cosine_ops`, `m = 16`, `ef_construction = 64`). The size matches `text-embedding-3-small` truncated to 512 dimensions, and approximate nearest-neighbour search keeps latency low as data grows. If the embedding model or its dimensions change, a new migration alters the column and everything is re-embedded.
- **`profile_embedding` on `restaurants`.** One "restaurant profile" vector (cuisine, vibe, dish summary) for broad queries like "date night" or "a gentle meal after being unwell", which no single dish matches.
- **`source_documents.sha256`.** Makes ingestion idempotent: unchanged files are skipped. Also serves as the **citation anchor** (file path) shown to the user.
- **`embedding_model TEXT` column** (value `openai/text-embedding-3-small@512`). Records which model and dimensions produced each vector, so ingestion can find and re-embed stale rows after a model change, and query vectors are never compared against vectors from a different model.
- **RLS enabled on `restaurants`, `menu_items`, `source_documents`.** The server runs `SET LOCAL app.tenant_id = $1` per request transaction. This is defense in depth against leaks.

---

## 5. Ingestion Pipeline (RAG indexing)

Entry point: `npm run ingest` runs `src/ingest/index.ts`, which replaces the stub `ingestAll()` in `src/ingest.ts`.

```mermaid
flowchart TD
  A["Discover seed/menus/tenantId/*"] --> B{"Format?"}
  B -->|csv| C["CSV parser with preamble skip + row repair"]
  B -->|docx| D["mammoth extractRawText"]
  B -->|pdf| E["pdfjs text layer"]
  E -->|"empty text"| F["OCR via tesseract.js"]
  D --> G["Line-based menu parser"]
  E --> G
  F --> G
  C --> H["Normalize: name, price, hours, neighborhood, diet, category"]
  G --> H
  H --> I["Dedupe restaurants per tenant by name_norm"]
  I --> J["Build chunk texts: item chunks + restaurant profile"]
  J --> K["Batch embed via OpenRouter: text-embedding-3-small, 512d"]
  K --> L["Upsert in one transaction per source document"]
```

### Steps and reasons

1. **Discover files and derive the tenant from the folder name** (`seed/menus/<tenantId>/`). Tenant ownership then comes from where a file is stored, not from file contents, which keeps a mislabelled file from leaking into another tenant. Tenants and users are upserted from `seed/tenants.json`.
2. **Parse each format into one intermediate shape** `{ restaurant: {name, address, hoursRaw}, items: [{name, description, priceRaw}] }`. Downstream steps then never care about the original format, and adding a new format (XLSX, images) only needs a new parser.
   - **CSV** (`csv-parse`, `relax_column_count`): scan forward to the line that starts with `restaurant,`, and drop footer lines (`-- end of export --`, `6 rows`). The MenuSync export has a preamble and footer.
   - **Broken CSV row repair:** when a row has more than 6 columns, rebuild it with anchors. The address ends in `CA \d{5}`, hours match a time pattern, and price is the first numeric token after the dish name. If repair still fails, fill the address and hours from other rows of the same restaurant. The Silver Lake Ramen "Shoyu Ramen, classic" row would otherwise be lost or corrupted.
   - **DOCX** (`mammoth.extractRawText`) and **text PDF** (`pdfjs-dist`) feed a **line-based menu parser**: line 1 is the name, a line matching an address pattern is the address, `Hours:` gives the hours, then each `Dish .... price` / `Dish  price` line is followed by a description line. All four documents follow this layout.
   - **Scanned PDF:** if the extracted text is empty, rasterize the page and **OCR it with `tesseract.js`**, then send the result to the same line parser. Marisol Oyster Bar is image-only, and `q15 "oysters"` depends on it. The English traineddata is vendored into `models/tesseract/` by `npm run warmup`, so OCR runs offline.
3. **Normalize:**
   - **Price parsing** (`$4.50`, `18`, `14.00 USD`, `32 + tax`) to `price_cents`. Price filters and budgets need numbers.
   - **Hours parsing** into the weekly JSON. It must handle `11am-10pm`, `11:30-22:30 daily`, `Mon-Fri 11-10, Sat-Sun 10-11, closed Tue` (exceptions override ranges), split shifts `12:00-15:00, 17:30-23:00`, overnight `5pm-1am`, and missing hours (`unknown`, which is never treated as "closed"). This is what "open right now" depends on.
   - **Neighborhood** taken from the address, with aliases (`Silverlake` to `Silver Lake`), for location queries like "in Silver Lake".
   - **Dietary and texture tags** from description keywords. These become hard filters for "vegan lunch" and soft signals for "gentle meal".
   - **Category** from keywords (coffee, tea, wine, lemonade = drink; rice/plain = side; tiramisu/tart = dessert). Needed so per-person budgets count real meals.
   - **Restaurant tags and price level:** cuisine is inferred from dish vocabulary (Thai, Italian, French...), and `typical_pp_cents` is the median main plus the median drink. These are precomputed so budget queries are a cheap SQL filter.
4. **Dedupe restaurants per tenant** with `name_norm = lower(name)` stripped of non-alphanumerics, merging fields from the richer source (prefer the document that has full hours). "Bella Nonnas Trattoria" (CSV) and "Bella Nonna's Trattoria" (PDF) are the same place, and duplicates would split ranking signal and fill result slots.
5. **Chunking:** one chunk **per menu item** plus one **profile chunk per restaurant**.
   - Dishes are natural atomic units. Item-level chunks make citations precise ("Pad See Ew, $13.00") and keep price filters exact.
   - The profile chunk captures restaurant-level meaning (cuisine, vibe, hours) that no single dish carries.
   - Item text template: `"{dish}. {description}. Tags: {dietary}. At {restaurant} ({cuisine}, {neighborhood}). ${price}"`. Adding the restaurant and cuisine context helps the embedding model tell apart dishes that share a name, such as Goi Cuon at two different restaurants.
6. **Embed with `openai/text-embedding-3-small` at 512 dimensions through OpenRouter** (`src/core/embeddings/openrouterEmbedder.ts`):
   - **Batching:** send up to 100 inputs per `/embeddings` request. The whole seed corpus (about 145 chunks) then takes 2 requests, which keeps ingestion fast and avoids per-request overhead and rate limits.
   - **Normalization:** L2-normalize each vector, and truncate to 512 values if the provider returned more. Cosine distance on normalized vectors is consistent, and truncation is valid for Matryoshka models.
   - **Content-hash cache:** store `sha256(chunk_text)` next to the vector, and skip the API call when the text hasn't changed. Re-ingesting an edited menu then only pays for the chunks that changed.
   - **Retries:** exponential backoff on 429 and 5xx responses, at most 3 attempts. If one batch still fails, the whole source document's transaction rolls back. A transient provider error should never leave a menu half-embedded.
   - **Abstraction:** all of this sits behind an `Embedder` interface (`embed(texts: string[]): Promise<Float32Array[]>`). Tests use a deterministic fake, and switching provider (OpenAI directly, or a local model) means writing one new class.
7. **Upsert in one transaction per source document**, keyed by `sha256`. Unchanged files are skipped, and a file that fails to parse rolls back cleanly without leaving half-ingested menus. Ingestion can be re-run safely at any time.

---

## 6. Query Pipeline (RAG retrieval + generation)

```mermaid
sequenceDiagram
  participant U as Browser
  participant S as NestJS AskController
  participant P as QueryParserService
  participant E as EmbeddingsService
  participant R as RetrievalService
  participant DB as Postgres
  participant L as OpenRouter
  U->>S: POST /api/ask {tenantId, query} + x-user-id
  S->>S: TenantAccessGuard checks user in tenant
  S->>P: parse(query, at)
  P-->>S: {text, priceMaxCents, perPersonCents, partySize, openNow, dietary, neighborhood}
  S->>E: embed(text), LRU cache first
  E->>L: POST /embeddings text-embedding-3-small, dimensions 512
  L-->>E: query vector
  S->>R: retrieve(tenantId, parsed, vector)
  R->>DB: vector kNN + FTS + trigram, filtered by tenant + constraints
  DB-->>R: candidate items and restaurant profiles
  R-->>S: ranked restaurants with matched dishes and computed facts
  S-->>U: SSE event results
  S->>L: POST /chat/completions gpt-4.1-mini, stream true
  L-->>S: streamed answer with citations
  S-->>U: SSE event answer tokens
```

### Steps and reasons

1. **Authorize** with a NestJS `TenantAccessGuard` that checks `userId` against `tenant_users` and rejects unknown pairs with 403. The tenant dropdown is not a security boundary, since a client could send any `tenantId`. A guard enforces the check once, for every tenant-scoped route, so a new endpoint can't forget it. In production `x-user-id` would be replaced by a JWT via `@nestjs/passport`. Here a header keeps the demo simple.
2. **Deterministic query parsing** (`src/core/retrieval/queryParser.ts`) using regex and lexicons:
   - `under $5`, `below 10`, `< $20` set `priceMaxCents`.
   - `$30 per person`, `$60 for 2`, `budget of 100 for 4 people` set `perPersonCents` and `partySize`.
   - `cheap`, `budget` set a low price-level boost. `fancy`, `date night` set a high one.
   - `open now`, `right now`, `tonight` set `openNow`, evaluated at `options.at` (the reference time) in the tenant's timezone.
   - `vegan`, `vegetarian`, `spicy` set dietary filters. `in Silver Lake` sets `neighborhood`.
   - The leftover text becomes the semantic query.

   Vectors cannot do numeric constraints. Rules are fast, free, testable, and add no latency, which keeps the eval reproducible. An optional LLM-based parser (`openai/gpt-4.1-mini` with structured JSON output) can be enabled behind `LLM_QUERY_PARSER=true` for phrasing the rules miss, with the rule result as the fallback.
3. **Embed the semantic query** with `text-embedding-3-small` at 512 dimensions, through `EmbeddingsService`:
   - **The same model and dimensions as ingestion are mandatory.** Vectors from different models live in different spaces and can't be compared.
   - **Cache:** an in-process LRU cache (about 5,000 entries, 1-hour TTL) keyed by `(model, dims, normalizedQuery)`, plus Redis later. Popular queries such as "pizza" or "vegan" then skip the network call (about 150 ms).
   - **Timeout and fallback:** 2 s timeout. On failure, skip the semantic arm and continue with lexical plus structured retrieval, and flag `degraded: true` in the response. Search should still work if the embedding API is slow or down.
4. **Hybrid retrieval in Postgres**, always `WHERE tenant_id = $1` (plus RLS):
   - **Semantic:** top 50 items by cosine distance, and top 10 restaurant profiles. This handles intent-style queries ("gentle meal", "date night").
   - **Lexical:** `ts_rank` over `tsv` and `similarity()` from `pg_trgm` over dish and restaurant names. This guarantees exact matches on names and partial names ("pad see ew", "tom kha", "Nonnas") whatever the embedding model does, and it is the retrieval that still works when the embedding call fails.
   - **Structured:** `price_cents <= priceMax`, `dietary @> ARRAY[...]`, neighborhood match, and the open-now check against `hours`. Filters are **hard** when the user stated them explicitly ("under $5") and **soft boosts** when inferred ("cheap"). Hard filters guarantee correctness of "dishes under X", while soft boosts avoid empty results.
5. **Fusion and aggregation:** combine the ranked lists with **Reciprocal Rank Fusion** (`score = sum 1/(60 + rank)`), then group item hits by restaurant (`max item score + 0.3 * sum of next two`, plus profile score). Raw cosine, `ts_rank`, and trigram scores sit on different scales, and RRF is robust without tuning. The user wants restaurants, with dishes as evidence.
6. **Compute facts deterministically** for each returned restaurant: matched dishes with prices, cheapest main, `typical_pp_cents`, an estimated party total (`partySize * per-person`), whether it fits the stated budget, and open-now status with today's hours. LLMs are unreliable at arithmetic and price lookups, so the numbers are computed in code and the LLM only phrases them.
7. **`search()` (the eval contract)** in `src/search.ts` calls the same `src/core/retrieval` functions directly, without booting NestJS, and returns the steps 2 to 6 output as `Result[]` (`restaurantId`, `name`, `score`, `matched` = dish names). There is no LLM call here, so recall@3 and the leak checks measure the retriever directly. The only network call is the query embedding, so the eval needs `OPENROUTER_API_KEY`.
8. **Grounded generation with `openai/gpt-4.1-mini` via OpenRouter** (`src/core/llm/openrouterChat.ts`, using the OpenAI-compatible `POST {OPENROUTER_BASE_URL}/chat/completions` with `stream: true` and native `fetch`, so no SDK dependency):
   - **Why `gpt-4.1-mini`:** low time to first token for a streaming UI, reliable at following the grounding and citation rules, and about $0.001 per answer (section 2.5).
   - **Request:** `{ models: ["openai/gpt-4.1-mini", "openai/gpt-4o-mini"], messages, stream: true, temperature: 0.2, max_tokens: 400 }`. The `models` array turns on OpenRouter's automatic fallback, so a provider outage doesn't cost answers.
   - **Why OpenRouter:** the same key and base URL serve embeddings and chat. Models can be switched through `OPENROUTER_CHAT_MODEL` without code changes.
   - **Request headers:** send `HTTP-Referer` and `X-Title`, which OpenRouter uses to attribute traffic in its dashboard, for cost tracking per app.
   - **Context:** the top 5 restaurants, numbered `[R1]..[R5]`, each with name, neighborhood, hours, open-now status, computed budget facts, and the top matched dishes `[R1.d2] Pad See Ew, $13.00, Wide rice noodles...`. The context is compact and numbered so the model can cite and stays within a small token budget.
   - **System prompt rules:** answer only from the context, cite every claim with `[Rn]`/`[Rn.dm]`, use the provided prices and budget figures verbatim, never invent dishes or prices, and if the context does not contain the answer, say so. These rules prevent hallucination, which is the main RAG failure mode.
   - **Temperature 0.2, max 400 tokens, 15 s overall timeout, cancelled on client disconnect** (an `AbortController` tied to the SSE request). This gives consistent, cheap, bounded latency, and no tokens are paid for after the user navigates away.
   - **Graceful degradation:** if OpenRouter fails, the UI still shows the ranked results and citations with a notice. Retrieval value should not depend on the LLM being up.
   - **Usage logging:** log `usage.prompt_tokens`/`completion_tokens` and the model OpenRouter actually used, per tenant, through a Nest interceptor. This supports per-tenant cost attribution and shows how often the fallback model is used.
9. **Citations to the UI:** each `[Rn.dm]` maps to `{restaurant, dish, price, sourceFile}`, so users can verify the answer, and each claim can be traced back to an uploaded menu file.

### Example: "dinner for 2 under $30 per person" (tenant `loc_lumen`)

The parser produces `{perPersonCents: 3000, partySize: 2, text: "dinner"}`. SQL filters restaurants with `typical_pp_cents <= 3000` that are open at dinner time. The facts block contains, for example, "Bahn Thai Kitchen: typical $18/person, est. $36 for 2". The LLM then writes: "Bahn Thai Kitchen fits at about $18 per person [R1]; try Pad See Ew ($13) [R1.d1] ...".

---

## 7. API Control Plane (NestJS)

### 7.1 Module structure

```mermaid
flowchart TD
  AppModule --> ConfigModule
  AppModule --> DatabaseModule
  AppModule --> TenantsModule
  AppModule --> SearchModule
  AppModule --> AskModule
  AppModule --> HealthModule
  AppModule --> IngestModule
  SearchModule --> RetrievalModule
  AskModule --> RetrievalModule
  AskModule --> LlmModule
  RetrievalModule --> EmbeddingsModule
  RetrievalModule --> DatabaseModule
  IngestModule --> EmbeddingsModule
  TenantsModule --> DatabaseModule
```

What each module does, and why it is separate:

- **`ConfigModule`** (`@nestjs/config` with a `zod` schema) validates the environment once at boot, so the app fails fast if a value like `OPENROUTER_API_KEY` is missing or a dimension is wrong.
- **`DatabaseModule`** provides a `pg` `Pool` plus `TenantDb.withTenant(tenantId, fn)`, which opens a transaction and runs `SET LOCAL app.tenant_id`. RLS needs that per-request session variable, and centralizing it means no service can query without it. Raw `pg` is used instead of an ORM because pgvector operators, `tsvector`, trigram and RLS are all raw SQL. An ORM would add abstraction without making any of that easier.
- **`TenantsModule`** provides `TenantsController` (`GET /api/tenants`) and the `TenantAccessGuard`. Tenant ownership logic lives in one place.
- **`EmbeddingsModule`** provides `EmbeddingsService`, which wraps the core `OpenRouterEmbedder` with an LRU cache and implements the `Embedder` interface. Retrieval and ingestion then share one cached client, and tests swap in a fake through DI.
- **`RetrievalModule`** provides `RetrievalService`, which wraps `src/core/retrieval` (query parser, hybrid SQL, fusion, facts). It exposes the core logic to Nest without copying it, so the eval and the API run identical code.
- **`LlmModule`** provides `AnswerService`, which wraps `src/core/llm` (prompt builder and streaming `gpt-4.1-mini` client). Swapping or mocking the model is then a DI concern.
- **`SearchModule`** provides `SearchController` (`POST /api/search`), the fast endpoint that returns retrieval results only.
- **`AskModule`** provides `AskController` (`POST /api/ask`, server-sent events), which returns retrieval results first and then the LLM answer.
- **`IngestModule`** provides `IngestController` (`POST /api/admin/ingest`, guarded by an admin role) plus a standalone entry point. Ingestion can be triggered over HTTP now and moved to a BullMQ worker later (`@nestjs/bullmq`) without restructuring.
- **`HealthModule`** (`@nestjs/terminus`) serves `GET /healthz`, which checks Postgres and pings OpenRouter (cached for 60 s), for Docker and load balancer health checks.

### 7.2 Endpoints

- `GET /api/tenants` returns the tenants the current `x-user-id` belongs to. This feeds the dropdown, which shows only tenants the user may query.
- `POST /api/search` with `{ tenantId, query, at?, limit? }` returns `{ results, parsed, degraded }`. This is retrieval only: fast, cacheable, and the same logic as `search()`.
- `POST /api/ask` with `{ tenantId, query, at? }` returns an **SSE stream**: one `results` event (immediate), then `token` events, then a `done` event with citations and usage. Results render instantly while `gpt-4.1-mini` streams, so perceived latency stays low.
  - **Implementation:** `@Post()` with `@Res()` writing `text/event-stream` directly. NestJS's built-in `@Sse()` decorator only supports `GET`, and the query should go in a POST body, not a URL.
- `POST /api/admin/ingest` re-runs ingestion for a tenant (admin only).
- `GET /healthz` checks liveness and readiness.

### 7.3 Cross-cutting concerns

- **Validation:** a `ZodValidationPipe` on DTOs (`tenantId` is a non-empty string, `query` is 1 to 300 characters, `at` is ISO 8601). The same zod schemas also type the core functions, so one schema is the source of truth. (The usual Nest alternative, `class-validator`, depends on decorator metadata and would duplicate the types.)
- **Rate limiting:** `@nestjs/throttler`, per user (for example 30 requests per minute on `/api/ask`, 120 on `/api/search`). In-memory storage now, Redis storage once there are multiple instances. This controls OpenRouter cost and abuse.
- **Logging and metrics:** an interceptor logs request id, tenant, latency, the `degraded` flag, and LLM token usage, for latency and cost per tenant.
- **Errors:** a global exception filter maps upstream OpenRouter errors to `502` with a safe message. Provider error bodies and the API key are never returned to clients.
- **OpenAPI:** `@nestjs/swagger` serves `/docs`, so frontend and API consumers have a typed contract.

---

## 8. Frontend (search bar)

- Static `public/index.html` + `public/app.js` (vanilla ES modules), served by `@nestjs/serve-static`. There is no frontend toolchain in the repo, and a single page doesn't justify adding React or Vite. This can be upgraded later without touching the API.
- Layout: a **tenant `<select>`** (from `/api/tenants`), a **query input** with example-query chips (budget, dietary, dish), a **results list** (restaurant cards with matched dishes, prices, open-now badge, and source file), and an **answer panel** that streams the LLM text with clickable citation chips that highlight the matching card.
- Changing the tenant clears the results and re-scopes the next query, so results from two tenants never show together.

---

## 9. Configuration

Add to `.env.example`:

```
OPENROUTER_API_KEY=
OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
OPENROUTER_APP_URL=http://localhost:3000
OPENROUTER_APP_NAME=menu-search

# Answer generation
OPENROUTER_CHAT_MODEL=openai/gpt-4.1-mini
OPENROUTER_CHAT_FALLBACK_MODELS=openai/gpt-4o-mini
LLM_TEMPERATURE=0.2
LLM_MAX_TOKENS=400
LLM_QUERY_PARSER=false

# Embeddings (must match the vector(512) column)
EMBEDDINGS_BASE_URL=https://openrouter.ai/api/v1
EMBEDDINGS_MODEL=openai/text-embedding-3-small
EMBEDDINGS_DIMENSIONS=512

DEFAULT_TIMEZONE=America/Los_Angeles
```

Settings are validated at boot by `ConfigModule` with a shared zod schema (`src/core/config.ts`). The same schema is reused by the `tsx` CLIs (ingest, eval). The app fails fast on a bad config, and secrets are never hard-coded.

- **Dimension check at boot:** the app checks that `EMBEDDINGS_DIMENSIONS` matches the database column (`SELECT atttypmod FROM pg_attribute ...`) and refuses to start on a mismatch. Otherwise a config typo would silently break every vector query.
- **Separate embeddings URL:** `EMBEDDINGS_BASE_URL` is separate from the chat URL, so embeddings can be pointed at OpenAI directly if OpenRouter's embedding coverage changes, with no code change.
- **README update:** the README promises "no network calls". That is no longer true: `npm run ingest`, `npm run eval`, and the API all need `OPENROUTER_API_KEY` and network access. The README is updated to say so.

---

## 10. Proposed File Layout

```
db/migrations/001_init.sql              schema, vector(512), HNSW/GIN/trgm indexes, RLS
nest-cli.json, .swcrc                   SWC builder with decoratorMetadata for NestJS DI

src/core/                               framework-free domain layer (no @nestjs imports)
  config.ts                             zod env schema shared by Nest and CLIs
  db/pool.ts, db/withTenant.ts          pg Pool + SET LOCAL app.tenant_id transaction helper
  embeddings/embedder.ts                Embedder interface
  embeddings/openrouterEmbedder.ts      /embeddings client, batching, 512d truncate+normalize, retry
  embeddings/cache.ts                   LRU query-embedding cache
  ingest/index.ts                       ingestAll() orchestration
  ingest/discover.ts
  ingest/parsers/{csv,docx,pdf,ocr,menuText}.ts
  ingest/normalize/{price,hours,neighborhood,tags,category,name}.ts
  ingest/upsert.ts
  retrieval/queryParser.ts
  retrieval/hybrid.ts                   SQL for vector, FTS, trigram
  retrieval/fusion.ts                   RRF + restaurant aggregation
  retrieval/facts.ts                    budget, open-now, price computations
  retrieval/retrieve.ts                 end-to-end retrieve(tenantId, query, opts)
  llm/openrouterChat.ts                 streaming gpt-4.1-mini client, models fallback, abort
  llm/prompt.ts                         context builder + system prompt

src/api/                                NestJS control plane (thin wrappers over core)
  main.ts                               bootstrap, global pipes/filters/interceptors, swagger
  app.module.ts
  config/config.module.ts
  database/database.module.ts
  tenants/{tenants.module,tenants.controller,tenant-access.guard}.ts
  embeddings/{embeddings.module,embeddings.service}.ts
  retrieval/{retrieval.module,retrieval.service}.ts
  llm/{llm.module,answer.service}.ts
  search/{search.module,search.controller,search.dto}.ts
  ask/{ask.module,ask.controller}.ts    POST + SSE streaming
  ingest/{ingest.module,ingest.controller}.ts
  health/health.module.ts
  common/{zod-validation.pipe,upstream-exception.filter,logging.interceptor}.ts

src/ingest.ts                           keeps existing entry point -> core/ingest
src/search.ts                           search() eval contract -> core/retrieval (no Nest boot)
src/types.ts                            unchanged
public/index.html, public/app.js        search bar UI
tools/migrate.ts                        applies db/migrations
tools/warmup.ts                         vendors tesseract eng.traineddata (MiniLM no longer needed)
eval/qa.jsonl + eval/run-qa.ts          budget/price answer checks (new, harness untouched)
test/*.test.ts                          unit tests via node:test with fake Embedder/LLM
```

**Script changes in `package.json`:**

- `"dev": "nest start --watch -b swc"` and `"start": "node dist/api/main.js"` (after `"build": "nest build -b swc"`). NestJS needs SWC for decorator metadata, as explained in section 2.5.
- `ingest`, `eval`, `migrate`, `warmup` stay on `tsx`. These scripts only import `src/core`, so they need no decorators and keep their fast startup.

**Dependency changes:**

- Add `@nestjs/core`, `@nestjs/common`, `@nestjs/platform-express`, `@nestjs/config`, `@nestjs/throttler`, `@nestjs/terminus`, `@nestjs/swagger`, `@nestjs/serve-static`, `reflect-metadata`, `rxjs` for the control plane.
- Add dev dependencies `@nestjs/cli`, `@swc/cli`, `@swc/core` for SWC builds with decorator metadata.
- Add `zod` for one validation schema shared by DTOs, config, and core.
- Add `lru-cache` for query-embedding caching.
- Add `tesseract.js` for OCR of the scanned menu.
- Do **not** add the OpenAI SDK. Both OpenRouter endpoints are called with native `fetch`, which avoids SDK version drift.
- Remove `@xenova/transformers` and `models/Xenova/` once hosted embeddings are verified (keep them for one release if an offline fallback embedder is wanted).
- Optionally remove the unused `@qdrant/js-client-rest`, `@opensearch-project/opensearch`, and `natural` (and their compose services), to shrink the install and make clear which store is canonical. Keep `ioredis` for the throttler and embedding cache once there is more than one instance.

**`tsconfig.json` changes:** add `"experimentalDecorators": true` and `"emitDecoratorMetadata": true` so type-checking matches what SWC emits, and add `"dist"` to the excluded paths.

---

## 11. Testing and Evaluation

- **Unit tests** (`node:test` via `tsx --test`, so no new test framework) for the price parser, hours parser (every format listed in section 5), CSV row repair, name normalization and dedupe, and the query parser (budget and price phrases). These are where silent data bugs would hide.
- **NestJS e2e tests** (`@nestjs/testing` + `supertest`) for each route. They check that the guard returns 403 for a foreign tenant, that `/api/ask` emits `results`, `token` and `done` events in order, and that results still come back with `degraded: true` when the embedder or LLM fails. The embedder and LLM are overridden with fakes through `overrideProvider`, so these tests are deterministic and free.
- **`npm run eval`** (unchanged harness): target **recall@3 = 1.0 with zero leaks**, and p95 under 300 ms (one embedding call per query). The query cache brings repeated runs near the database-only latency. This is the only external signal in the repo, and the harness is not to be modified. It now needs `OPENROUTER_API_KEY`.
- **New `eval/qa.jsonl`** with budget and price questions, for example "dishes under $5 at Lumen" should return exactly the expected dish set, and "$20 per person for 2" should return the expected restaurants. Answers are checked against **deterministic facts**, not LLM prose. This covers the "specifics" requirement (budget, price) that the existing eval doesn't.
- **LLM answer smoke test** against `gpt-4.1-mini` (needs a key): every price in the answer must appear in the context, every claim must carry a citation, and questions that the menus can't answer must get a "not available" reply. This catches hallucinated prices automatically, and the same run can validate any future model swap.

---

## 12. Scaling Roadmap (when restaurants grow from 22 to thousands)

- **Ingestion moves to a job queue** (`@nestjs/bullmq` on Redis): upload, then the queue, then a worker that parses, embeds, and upserts, with status stored in `source_documents`. Uploads shouldn't block HTTP requests, OCR is CPU-heavy, and embedding calls need rate-limited batching. The worker is a second Nest app that reuses `IngestModule` and `EmbeddingsModule`.
- **Scale the NestJS API horizontally:** it is stateless, apart from caches that move to Redis. The throttler and embedding cache switch to Redis storage so limits and cache hits are shared across instances.
- **Partition `menu_items` by `HASH(tenant_id)`** once it passes about 10M rows, and tune HNSW `ef_search` together with pgvector iterative scans. Indexes stay small and queries touch one partition.
- **Redis cache** for `/api/search` results and query embeddings, keyed by `(tenant, normalized query, hour)`. Repeated queries are common, and this cuts both latency and LLM cost.
- **Read replicas** for query traffic, with the primary handling ingestion. Reads dominate.
- **Silo routing** for large or regulated tenants through `tenants.storage_location` (section 2.3).
- **Embedding cost at scale:** at $0.02 per million tokens, 1M dishes of about 40 tokens each costs about $0.80 to embed once. Re-embedding is only needed when a menu changes (content-hash cache) or the model changes. Cost is not a constraint.
- **Upgrades behind the same interfaces:** `text-embedding-3-large` at 512 or 1024 dimensions, or a reranker over the top 20 (for example Cohere Rerank or an LLM rerank with `gpt-4.1-mini`), can replace the current setup without touching the API. Changing dimensions needs one migration plus a re-embed, which the `embedding_model` column tracks.

---

## 13. Implementation Order

1. **Verify OpenRouter support:** run one `curl` each to `/embeddings` (`openai/text-embedding-3-small`, `dimensions: 512`) and `/chat/completions` (`openai/gpt-4.1-mini`). This confirms model availability and that `dimensions` is honored before the schema is fixed at `vector(512)`.
2. **Database layer:** migrations, RLS, and `withTenant` in `src/core/db`. Everything else depends on it.
3. **Parsers and normalizers** with unit tests. Data quality determines retrieval quality.
4. **`OpenRouterEmbedder`** (batching, truncation, retry, content-hash cache) and the idempotent upsert, then `npm run ingest`. This produces a searchable corpus.
5. **Retrieval:** query parser, query-embedding cache, hybrid retrieval, fusion, and facts, wired into `search()`. Iterate on `npm run eval` until recall@3 = 1.0 with no leaks. This proves retrieval before any framework or LLM work.
6. **Answer generation:** the `gpt-4.1-mini` streaming client and prompt in `src/core/llm`, smoke-tested from a script. Generation sits on top of proven retrieval.
7. **NestJS control plane:** SWC setup, modules, guard, pipes, throttler, `/api/search`, `/api/ask` (SSE), `/healthz`, and swagger, plus e2e tests with fake providers. The framework wraps core logic that already works, so problems here are only wiring.
8. **Static search-bar UI**, served by `@nestjs/serve-static`. This is the user-facing layer.
9. **Finish:** the QA eval for budget and price, README updates (network and key now required), `.env.example`, and removal of unused dependencies. This verifies the "specifics" requirement and documents the setup.

---

## 14. As Built: Where the Implementation Differs from This Plan

The system is implemented end to end as planned. The run steps are in `README.md`. These are the places where building it changed a decision, and why:

| Plan | As built | Why |
| --- | --- | --- |
| Upsert per source document | **One write transaction per tenant**, skipped entirely when all of the tenant's source `sha256` values are unchanged | One restaurant is often assembled from several files (a CSV export plus a dedicated PDF). Per-document writes could leave a restaurant half-updated; per-tenant writes are atomic and still cheap at menu scale. |
| RLS on the connection role | A dedicated **`menu_app` role** (SELECT only, plus the embedding cache) for every query path; the `menu` owner role is used only by migrations and ingestion | Table owners and superusers bypass RLS, so policies only protect queries made by a non-owner role. |
| `withTenant` sets `app.tenant_id` | It also runs `BEGIN READ ONLY` and `SET LOCAL hnsw.iterative_scan = relaxed_order` | Read-only makes the query path unable to write even if a bug slips in. Iterative scans keep HNSW from returning too few rows once the tenant filter is applied. |
| In-memory LRU query-embedding cache | **LRU plus a `query_embeddings` table** in Postgres | The cache survives restarts and is shared by the API, the CLIs and the eval, so repeat queries cost about 10 ms instead of a 650-1000 ms embedding call. |
| `@nestjs/throttler`, `@nestjs/serve-static`, `@nestjs/config`, `@nestjs/terminus` | A small `RateLimitGuard`, `app.useStaticAssets()`, the shared zod config, and a hand-written `/healthz` | Each replacement is a few lines and adds no dependencies. `useStaticAssets` is built into the Express adapter, and one zod schema already validates config for both Nest and the CLIs. The official packages can replace them later behind the same decorators, for example when rate limiting moves to Redis. |
| NestJS on CommonJS | **NestJS 12, native ESM, Express 5**, compiled by SWC; every constructor injection uses an explicit `@Inject(TOKEN)` | The repo is `"type": "module"`. With explicit tokens, DI does not depend on decorator metadata, so `tsx` (esbuild) can run the e2e tests directly. |
| Users come from `seed/tenants.json` only | Ingestion also grants **`DEMO_USER_ID`** (default `usr_demo`) a `demo` role on every tenant | It lets the UI switch tenants without real authentication. Set it empty to disable. |
| Fixed Postgres port 5432 | `POSTGRES_PORT` override in `docker-compose.yml` | Many machines already run a local Postgres on 5432. |
| e2e tests compiled with SWC into `dist-test/` | `tsx --test test/e2e/*.test.ts` | It works because of the explicit `@Inject` tokens and needs no extra build step. |
| `pdfjs-dist` imported at module load | Loaded lazily inside `pdfToText()` | pdfjs probes for a native canvas when it loads and prints warnings. The API server never parses PDFs. |
| `warmup` downloads MiniLM | `warmup` caches tesseract's `eng.traineddata` | Embeddings are hosted now, so OCR data is the only local model. |

**Results on the seed data:**

- `npm run eval`: recall@3 = 1.000 over 15 queries, no cross-tenant leaks, p50 about 10 ms and p95 about 70-95 ms with a warm embedding cache.
- `npm run eval:qa`: 10/10 constraint checks pass (price caps, per-person budgets, categories, dietary tags, open now, neighbourhood).
- Tests: 21/21 unit and 5/5 e2e.
- A typical answer from `gpt-4.1-mini` costs about $0.0005-0.001.
- If the embedding call fails, search falls back to lexical, fuzzy and structured matching and reports `degraded: true`. If the LLM call fails, the retrieved cards are still returned.

**Still open:** removing the unused dependencies (`@xenova/transformers`, Qdrant, OpenSearch, `natural`) and their compose services, and an automated LLM answer smoke test (section 11). Prompt rules and citation parsing were checked by hand against live answers.
