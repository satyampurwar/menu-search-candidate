import { fileURLToPath } from 'node:url';

export const MENU_DIR = new URL('../seed/menus/', import.meta.url);

/** Read everything under seed/menus/ and make it searchable. */
export async function ingestAll(): Promise<void> {
  // TODO: this is yours.
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await ingestAll();
}
