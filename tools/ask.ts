/**
 * Retrieval + grounded answer from the chat model, streamed to the terminal.
 *
 *   npm run ask -- loc_lumen "dinner for 2 under $30 per person"
 */
import { closePools, getAppPool } from '../src/core/db/pool.js';
import { OpenRouterEmbedder } from '../src/core/embeddings/openrouterEmbedder.js';
import { QueryEmbedder } from '../src/core/embeddings/queryEmbedder.js';
import { ask } from '../src/core/llm/answer.js';
import { OpenRouterChat } from '../src/core/llm/openrouterChat.js';

const args = process.argv.slice(2);
const atFlag = args.find((a) => a.startsWith('--at='))?.slice(5);
const [tenantId, ...words] = args.filter((a) => !a.startsWith('--'));
if (!tenantId || words.length === 0) {
  console.error('usage: npm run ask -- <tenantId> "<question>" [--at=ISO]');
  process.exit(1);
}

const pool = getAppPool();
const deps = { pool, queryEmbedder: new QueryEmbedder(new OpenRouterEmbedder(), pool), chat: new OpenRouterChat() };

for await (const ev of ask(deps, tenantId, words.join(' '), { at: atFlag ?? '2026-03-12T19:30:00-07:00' })) {
  if (ev.type === 'results') {
    console.log(`\nretrieved: ${ev.retrieval.results.map((r, i) => `[R${i + 1}] ${r.name}`).join(', ') || '(none)'}\n`);
  } else if (ev.type === 'token') {
    process.stdout.write(ev.text);
  } else {
    console.log('\n');
    if (ev.error) console.log(`error: ${ev.error}`);
    for (const c of ev.citations) {
      console.log(`  ${c.ref.padEnd(6)} ${c.restaurant}${c.dish ? ` / ${c.dish}` : ''}  (${c.sourcePath ?? 'n/a'})`);
    }
    console.log(
      `\nmodel ${ev.model}  tokens ${ev.usage?.promptTokens ?? '?'}+${ev.usage?.completionTokens ?? '?'}  ` +
        `cost $${ev.usage?.costUsd?.toFixed(5) ?? '?'}  first token ${ev.timingsMs.firstToken} ms  total ${ev.timingsMs.total} ms\n`,
    );
  }
}
await closePools();
