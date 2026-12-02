import { localClock } from '../menu/hours.js';
import { formatCents } from '../menu/price.js';
import type { ParsedQuery } from '../retrieval/queryParser.js';
import type { RetrievalResult } from '../retrieval/types.js';

export interface Citation {
  /** "R1" for a restaurant, "R1.d2" for a dish. */
  ref: string;
  restaurantId: string;
  restaurant: string;
  dish?: string;
  priceCents?: number | null;
  sourcePath: string | null;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export const SYSTEM_PROMPT = `You answer questions about restaurant menus for one restaurant group.

Rules:
- Use ONLY the facts and dishes in the CONTEXT. Never invent restaurants, dishes, prices, hours or addresses.
- Cite every claim with its reference: [R1] for a restaurant, [R1.d2] for a dish. Put the citation right after the claim, one reference per bracket: [R1.d2][R1.d4].
- Copy prices and budget figures exactly as written in the CONTEXT; do not do your own arithmetic. The "Estimated mains" and "Fits/Exceeds the budget" facts are already computed.
- If the CONTEXT does not answer the question, say so plainly and suggest the closest options that are present.
- Mention when a place is closed at the requested time or does not list its hours.
- Be concise: 2 to 5 sentences or a short bullet list. No preamble, no closing pleasantries.`;

function describeConstraints(p: ParsedQuery): string {
  const parts: string[] = [];
  if (p.priceMaxCents != null) parts.push(`dishes at or under ${formatCents(p.priceMaxCents)}`);
  if (p.perPersonCents != null) parts.push(`budget ${formatCents(p.perPersonCents)} per person`);
  if (p.partySize) parts.push(`party of ${p.partySize}`);
  if (p.priceLevel) parts.push(p.priceLevel === 'low' ? 'cheaper places preferred' : 'upscale places preferred');
  if (p.openNow) parts.push('must be open now');
  if (p.meal) parts.push(`for ${p.meal}`);
  if (p.dietary.length) parts.push(p.dietary.join(', '));
  if (p.neighborhood) parts.push(`in ${p.neighborhood}`);
  if (p.category) parts.push(`${p.category}s only`);
  return parts.length ? parts.join('; ') : 'none';
}

/** Builds the numbered, citable context and the message list for the chat model. */
export function buildPrompt(
  question: string,
  retrieval: RetrievalResult,
  tenantName: string,
  timeZone: string,
): { messages: ChatMessage[]; citations: Citation[] } {
  const citations: Citation[] = [];
  const at = new Date(retrieval.at);
  const { day } = localClock(at, timeZone);
  const localTime = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(at);

  const blocks = retrieval.results.map((r, idx) => {
    const ref = `R${idx + 1}`;
    citations.push({ ref, restaurantId: r.restaurantId, restaurant: r.name, sourcePath: r.sourcePaths[0] ?? null });
    const dishes = r.items.map((it, j) => {
      const dref = `${ref}.d${j + 1}`;
      citations.push({
        ref: dref,
        restaurantId: r.restaurantId,
        restaurant: r.name,
        dish: it.name,
        priceCents: it.priceCents,
        sourcePath: it.sourcePath,
      });
      const tags = it.dietary.length ? ` (tags: ${it.dietary.join(', ')})` : '';
      return `  [${dref}] ${it.name}, ${formatCents(it.priceCents)}${it.description ? `: ${it.description}` : ''}${tags}`;
    });
    return [
      `[${ref}] ${r.name}${r.cuisine.length ? `, ${r.cuisine.join('/')}` : ''}`,
      ...r.facts.map((f) => `  - ${f}`),
      '  Dishes:',
      ...dishes,
    ].join('\n');
  });

  const context = [
    `Restaurant group: ${tenantName}`,
    `Requested time: ${day} ${localTime} (${timeZone})`,
    `Constraints understood from the question: ${describeConstraints(retrieval.parsed)}`,
    '',
    blocks.length ? blocks.join('\n\n') : '(no matching restaurants)',
  ].join('\n');

  return {
    citations,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: `CONTEXT:\n${context}\n\nQUESTION: ${question}` },
    ],
  };
}
