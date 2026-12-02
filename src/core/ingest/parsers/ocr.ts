import { join } from 'node:path';
import { createWorker, type Worker } from 'tesseract.js';
import { PROJECT_ROOT } from '../../config.js';

/** eng.traineddata is cached here on first use (npm run warmup), so later runs are offline. */
export const TESSERACT_CACHE = join(PROJECT_ROOT, 'models', 'tesseract');

let worker: Promise<Worker> | undefined;

function getWorker(): Promise<Worker> {
  worker ??= createWorker('eng', 1, { cachePath: TESSERACT_CACHE });
  return worker;
}

export async function ocrImage(image: Buffer): Promise<string> {
  const w = await getWorker();
  const { data } = await w.recognize(image);
  return data.text;
}

export async function closeOcr(): Promise<void> {
  if (!worker) return;
  const w = await worker;
  worker = undefined;
  await w.terminate();
}
