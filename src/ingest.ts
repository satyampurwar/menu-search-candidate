import { fileURLToPath } from 'node:url';
import { closePools, getOwnerPool } from './core/db/pool.js';
import { OpenRouterEmbedder } from './core/embeddings/openrouterEmbedder.js';
import { ingestAll as ingestCore, SEED_DIR } from './core/ingest/index.js';

export const MENU_DIR = new URL('../seed/menus/', import.meta.url);

/** Read everything under seed/menus/ and make it searchable. */
export async function ingestAll(opts: { force?: boolean; tenantId?: string } = {}): Promise<void> {
  await ingestCore(getOwnerPool(), new OpenRouterEmbedder(), {
    seedDir: SEED_DIR,
    ...opts,
    log: (m) => console.log(m),
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const tenantArg = args.find((a) => a.startsWith('--tenant='));
  await ingestAll({ force: args.includes('--force'), tenantId: tenantArg?.split('=')[1] });
  await closePools();
}
