import { getConfig } from '../config.js';
import type { Pool } from '../db/pool.js';
import { retrieve, type RetrieveDeps, type RetrieveOptions } from '../retrieval/retrieve.js';
import type { RetrievalResult } from '../retrieval/types.js';
import type { ChatClient, ChatUsage } from './openrouterChat.js';
import { buildPrompt, type Citation } from './prompt.js';

export type AskEvent =
  | { type: 'results'; retrieval: RetrievalResult }
  | { type: 'token'; text: string }
  | {
      type: 'done';
      answer: string;
      citations: Citation[];
      model: string | null;
      usage: ChatUsage | null;
      /** Set when the answer could not be generated; results are still valid. */
      error: string | null;
      timingsMs: { firstToken: number | null; total: number };
    };

export interface AskDeps extends RetrieveDeps {
  chat: ChatClient;
}

async function tenantInfo(pool: Pool, tenantId: string): Promise<{ name: string; timezone: string }> {
  const res = await pool.query<{ name: string; timezone: string }>('SELECT name, timezone FROM tenants WHERE id = $1', [
    tenantId,
  ]);
  return res.rows[0] ?? { name: tenantId, timezone: getConfig().DEFAULT_TIMEZONE };
}

/** Only keep citations the model actually used, in the order it used them. */
function usedCitations(answer: string, all: Citation[]): Citation[] {
  const seen = new Set<string>();
  const out: Citation[] = [];
  // Models sometimes group references: "[R1.d2, R1.d4]".
  for (const group of answer.matchAll(/\[((?:R\d+(?:\.d\d+)?)(?:\s*[,;]\s*R\d+(?:\.d\d+)?)*)\]/g)) {
    for (const ref of group[1]!.split(/\s*[,;]\s*/)) {
      if (seen.has(ref)) continue;
      const c = all.find((x) => x.ref === ref);
      if (c) {
        seen.add(ref);
        out.push(c);
      }
    }
  }
  return out;
}

/**
 * Retrieval first (emitted immediately), then a grounded answer streamed
 * from the chat model. A failed generation still ends with a `done` event, so
 * callers always get the ranked results.
 */
export async function* ask(
  deps: AskDeps,
  tenantId: string,
  question: string,
  opts: RetrieveOptions = {},
): AsyncGenerator<AskEvent> {
  const started = performance.now();
  const retrieval = await retrieve(deps, tenantId, question, { limit: 5, ...opts });
  yield { type: 'results', retrieval };

  const tenant = await tenantInfo(deps.pool, tenantId);
  const { messages, citations } = buildPrompt(question, retrieval, tenant.name, tenant.timezone);

  let answer = '';
  let model: string | null = null;
  let usage: ChatUsage | null = null;
  let error: string | null = null;
  let firstToken: number | null = null;
  try {
    for await (const ev of deps.chat.stream(messages, { signal: opts.signal })) {
      if (ev.type === 'token') {
        firstToken ??= Math.round(performance.now() - started);
        answer += ev.text;
        yield ev;
      } else {
        model = ev.model;
        usage = ev.usage;
      }
    }
  } catch (err) {
    if (opts.signal?.aborted) return;
    error = err instanceof Error ? err.message : String(err);
  }

  yield {
    type: 'done',
    answer,
    citations: usedCitations(answer, citations),
    model,
    usage,
    error,
    timingsMs: { firstToken, total: Math.round(performance.now() - started) },
  };
}
