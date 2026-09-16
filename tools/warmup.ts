/**
 * Pre-downloads the local embedding model into models/ so the interview
 * machine never needs the network. Run once during setup:
 *
 *   npm run warmup
 */
import { env, pipeline } from '@xenova/transformers';

env.localModelPath = new URL('../models/', import.meta.url).pathname;
env.cacheDir = new URL('../models/', import.meta.url).pathname;

const MODEL = 'Xenova/all-MiniLM-L6-v2';
console.log(`fetching ${MODEL} ...`);
const extractor = await pipeline('feature-extraction', MODEL);
const out = await extractor('pad see ew', { pooling: 'mean', normalize: true });
console.log('ok — dims:', out.data.length);
