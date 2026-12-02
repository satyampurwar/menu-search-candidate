import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { z } from 'zod';

/** Repo root, found by walking up to package.json, so paths work from both src/ (tsx) and dist/ (SWC build). */
export const PROJECT_ROOT = (() => {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, 'package.json'))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error('package.json not found above ' + fileURLToPath(import.meta.url));
    dir = parent;
  }
  return dir;
})();

loadEnv({ path: join(PROJECT_ROOT, '.env'), quiet: true });

const csv = z
  .string()
  .default('')
  .transform((s) =>
    s
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean),
  );

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),

  /** Owner role: migrations and ingestion. Bypasses RLS. */
  DATABASE_URL: z.string().default('postgres://menu:menu@localhost:5432/menu'),
  /** Least-privilege role used by every query path. Subject to RLS. */
  APP_DATABASE_URL: z.string().default('postgres://menu_app:menu_app@localhost:5432/menu'),

  OPENROUTER_API_KEY: z.string().default(''),
  OPENROUTER_BASE_URL: z.string().url().default('https://openrouter.ai/api/v1'),
  OPENROUTER_APP_URL: z.string().default('http://localhost:3000'),
  OPENROUTER_APP_NAME: z.string().default('menu-search'),

  OPENROUTER_CHAT_MODEL: z.string().default('openai/gpt-4.1-mini'),
  OPENROUTER_CHAT_FALLBACK_MODELS: csv,
  LLM_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.2),
  LLM_MAX_TOKENS: z.coerce.number().int().positive().default(400),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),

  EMBEDDINGS_BASE_URL: z.string().url().default('https://openrouter.ai/api/v1'),
  EMBEDDINGS_MODEL: z.string().default('openai/text-embedding-3-small'),
  EMBEDDINGS_DIMENSIONS: z.coerce.number().int().positive().default(512),
  EMBEDDINGS_TIMEOUT_MS: z.coerce.number().int().positive().default(4000),

  DEFAULT_TIMEZONE: z.string().default('America/Los_Angeles'),
  /** Granted membership of every tenant at ingest, so the demo UI can switch tenants. Empty disables it. */
  DEMO_USER_ID: z.string().default('usr_demo'),
  /** Required in the x-admin-token header for POST /api/admin/ingest. Empty disables the endpoint. */
  ADMIN_TOKEN: z.string().default(''),

  RATE_LIMIT_ASK_PER_MIN: z.coerce.number().int().positive().default(30),
  RATE_LIMIT_SEARCH_PER_MIN: z.coerce.number().int().positive().default(120),
});

export type AppConfig = z.infer<typeof schema>;

let cached: AppConfig | undefined;

export function getConfig(): AppConfig {
  if (!cached) {
    const parsed = schema.safeParse(process.env);
    if (!parsed.success) {
      throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
    }
    cached = parsed.data;
  }
  return cached;
}

export function embeddingModelTag(cfg: AppConfig = getConfig()): string {
  return `${cfg.EMBEDDINGS_MODEL}@${cfg.EMBEDDINGS_DIMENSIONS}`;
}
