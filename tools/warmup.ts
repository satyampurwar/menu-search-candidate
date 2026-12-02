/**
 * Pre-downloads the OCR language data (used for the scanned PDF menu) into
 * models/tesseract so `npm run ingest` does not fetch it mid-run. Run once:
 *
 *   npm run warmup
 *
 * Embeddings and answers come from OpenRouter, so there is no local model.
 */
import { createWorker } from 'tesseract.js';
import { TESSERACT_CACHE } from '../src/core/ingest/parsers/ocr.js';

console.log(`caching tesseract eng.traineddata in ${TESSERACT_CACHE} ...`);
const worker = await createWorker('eng', 1, { cachePath: TESSERACT_CACHE });
await worker.terminate();
console.log('ok');
