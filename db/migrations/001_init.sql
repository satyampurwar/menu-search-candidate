CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Superusers bypass RLS, so every query path connects as this role instead.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'menu_app') THEN
    CREATE ROLE menu_app LOGIN PASSWORD 'menu_app';
  END IF;
END
$$;

CREATE TABLE tenants (
  id               text PRIMARY KEY,
  name             text NOT NULL,
  timezone         text NOT NULL DEFAULT 'America/Los_Angeles',
  storage_location text NOT NULL DEFAULT 'pooled',
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tenant_users (
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id   text NOT NULL,
  role      text NOT NULL DEFAULT 'member',
  PRIMARY KEY (tenant_id, user_id)
);
CREATE INDEX tenant_users_user_idx ON tenant_users (user_id);

CREATE TABLE source_documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  path        text NOT NULL,
  format      text NOT NULL,
  sha256      text NOT NULL,
  extraction  text NOT NULL DEFAULT 'text',
  ingested_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, path)
);

CREATE TABLE restaurants (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name              text NOT NULL,
  name_norm         text NOT NULL,
  name_search       text NOT NULL,
  address           text,
  neighborhood      text,
  hours_raw         text,
  hours             jsonb,
  cuisine           text[] NOT NULL DEFAULT '{}',
  typical_pp_cents  int,
  min_price_cents   int,
  max_price_cents   int,
  source_paths      text[] NOT NULL DEFAULT '{}',
  profile_text      text NOT NULL DEFAULT '',
  profile_sha       text,
  profile_embedding vector(512),
  embedding_model   text,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name_norm)
);
CREATE INDEX restaurants_name_trgm ON restaurants USING gin (name_search gin_trgm_ops);
CREATE INDEX restaurants_profile_hnsw ON restaurants USING hnsw (profile_embedding vector_cosine_ops);

CREATE TABLE menu_items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  restaurant_id      uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  source_document_id uuid REFERENCES source_documents(id) ON DELETE SET NULL,
  name               text NOT NULL,
  name_search        text NOT NULL,
  description        text NOT NULL DEFAULT '',
  price_cents        int,
  price_raw          text,
  category           text NOT NULL DEFAULT 'main',
  dietary            text[] NOT NULL DEFAULT '{}',
  chunk_text         text NOT NULL,
  chunk_sha          text NOT NULL,
  embedding          vector(512),
  embedding_model    text,
  -- Dish names are often non-English, so they are indexed unstemmed as well as stemmed.
  tsv tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', name_search), 'A') ||
    setweight(to_tsvector('english', name_search), 'A') ||
    setweight(to_tsvector('english', description), 'B')
  ) STORED
);
CREATE INDEX menu_items_tenant_restaurant ON menu_items (tenant_id, restaurant_id);
CREATE INDEX menu_items_tenant_price ON menu_items (tenant_id, price_cents);
CREATE INDEX menu_items_tsv ON menu_items USING gin (tsv);
CREATE INDEX menu_items_dietary ON menu_items USING gin (dietary);
CREATE INDEX menu_items_name_trgm ON menu_items USING gin (name_search gin_trgm_ops);
CREATE INDEX menu_items_embedding_hnsw ON menu_items USING hnsw (embedding vector_cosine_ops);

-- Query text is not tenant data, so this cache is shared across tenants.
CREATE TABLE query_embeddings (
  model      text NOT NULL,
  query_sha  text NOT NULL,
  embedding  vector(512) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (model, query_sha)
);

ALTER TABLE source_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE menu_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON source_documents
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON restaurants
  USING (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON menu_items
  USING (tenant_id = current_setting('app.tenant_id', true));

GRANT USAGE ON SCHEMA public TO menu_app;
GRANT SELECT ON tenants, tenant_users, source_documents, restaurants, menu_items TO menu_app;
GRANT SELECT, INSERT, UPDATE ON query_embeddings TO menu_app;
