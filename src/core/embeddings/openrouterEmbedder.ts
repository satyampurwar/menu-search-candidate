import { embeddingModelTag, getConfig, type AppConfig } from '../config.js';
import { l2normalize, UpstreamError, type Embedder } from './embedder.js';

const BATCH_SIZE = 100;
const MAX_ATTEMPTS = 3;

interface EmbeddingsResponse {
  data?: Array<{ index: number; embedding: number[] }>;
  error?: { message?: string };
}

/** OpenAI-compatible /embeddings client (OpenRouter by default). */
export class OpenRouterEmbedder implements Embedder {
  readonly modelTag: string;
  readonly dimensions: number;

  constructor(private readonly cfg: AppConfig = getConfig()) {
    this.modelTag = embeddingModelTag(cfg);
    this.dimensions = cfg.EMBEDDINGS_DIMENSIONS;
  }

  async embed(texts: string[], opts: { signal?: AbortSignal } = {}): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      out.push(...(await this.embedBatch(texts.slice(i, i + BATCH_SIZE), opts.signal)));
    }
    return out;
  }

  private async embedBatch(input: string[], signal?: AbortSignal): Promise<number[][]> {
    if (!this.cfg.OPENROUTER_API_KEY) throw new UpstreamError('OPENROUTER_API_KEY is not set');
    let lastErr: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        const res = await fetch(`${this.cfg.EMBEDDINGS_BASE_URL}/embeddings`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.cfg.OPENROUTER_API_KEY}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': this.cfg.OPENROUTER_APP_URL,
            'X-Title': this.cfg.OPENROUTER_APP_NAME,
          },
          body: JSON.stringify({ model: this.cfg.EMBEDDINGS_MODEL, input, dimensions: this.dimensions }),
          signal: anySignal(signal, AbortSignal.timeout(this.cfg.EMBEDDINGS_TIMEOUT_MS * (input.length > 1 ? 5 : 1))),
        });
        const body = (await res.json().catch(() => ({}))) as EmbeddingsResponse;
        if (!res.ok || !body.data) {
          const err = new UpstreamError(`embeddings ${res.status}: ${body.error?.message ?? 'no data'}`, res.status);
          if (res.status === 429 || res.status >= 500) throw err;
          lastErr = err;
          break;
        }
        return body.data
          .sort((a, b) => a.index - b.index)
          // Matryoshka-trained models stay valid when truncated, in case the provider ignored `dimensions`.
          .map((d) => l2normalize(d.embedding.slice(0, this.dimensions)));
      } catch (err) {
        lastErr = err;
        if (signal?.aborted || attempt === MAX_ATTEMPTS) break;
        await new Promise((r) => setTimeout(r, 250 * 2 ** (attempt - 1)));
      }
    }
    throw lastErr instanceof Error ? lastErr : new UpstreamError(String(lastErr));
  }
}

export function anySignal(...signals: Array<AbortSignal | undefined>): AbortSignal {
  return AbortSignal.any(signals.filter((s): s is AbortSignal => Boolean(s)));
}
