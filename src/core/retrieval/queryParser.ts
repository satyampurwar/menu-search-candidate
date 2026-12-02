import { searchText } from '../menu/text.js';

export type PriceLevel = 'low' | 'high';
export type Meal = 'breakfast' | 'lunch' | 'dinner' | 'late';

export interface ParsedQuery {
  original: string;
  /** What is left for semantic and lexical matching after constraints are removed. */
  text: string;
  /**
   * The dish the question is about ("shrimp", "tacos"): `text` without words
   * already captured as meal, dietary, category or intent. Empty when the
   * question names no dish.
   */
  subject: string;
  /** Hard: dish must cost at most this ("under $5", "below 10"). */
  priceMaxCents: number | null;
  /** Hard: restaurant's typical main per person must fit ("$30 per person", "$60 for 2"). */
  perPersonCents: number | null;
  partySize: number | null;
  /** Soft: "cheap" vs "fancy"/"date night". */
  priceLevel: PriceLevel | null;
  /** Hard: exclude places known to be closed at the reference time. */
  openNow: boolean;
  /** Soft: prefer places open during this meal on the reference day. */
  meal: Meal | null;
  /** Hard: at least one matching dish must carry every tag. */
  dietary: string[];
  /** Soft: dish attribute tags implied by intent ("gentle meal" -> mild, light, ...). */
  softTags: string[];
  /** Hard: restaurant neighbourhood, only when phrased as "in X" / "near X". */
  neighborhood: string | null;
  /** Category the question is about, when explicit ("drinks under $6"). */
  category: 'drink' | 'dessert' | null;
}

const NUM = '(\\d{1,4}(?:\\.\\d{1,2})?)';
const WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, couple: 2,
};

const INTENTS: Array<{ re: RegExp; softTags?: string[]; priceLevel?: PriceLevel; strip: boolean }> = [
  {
    re: /\b(gentle|unwell|sick|ill|recovering|recovery|upset stomach|hangover|comfort(?:ing)?|soothing|easy on the stomach|bland)\b/g,
    softTags: ['mild', 'light', 'delicate', 'plain', 'clean', 'simple'],
    strip: false,
  },
  { re: /\b(date night|romantic|anniversary|special occasion|fancy|upscale|splurge|fine dining)\b/g, priceLevel: 'high', strip: false },
  { re: /\b(cheap|cheapest|budget|inexpensive|affordable|value|bargain)\b/g, priceLevel: 'low', strip: true },
  { re: /\b(spicy|hot and spicy)\b/g, softTags: ['spicy'], strip: false },
  { re: /\b(refreshing|light bite|healthy)\b/g, softTags: ['refreshing', 'light', 'clean'], strip: false },
  { re: /\b(handmade|homemade|house made|fresh pasta)\b/g, softTags: ['handmade'], strip: false },
];

const DIETARY: Array<[tag: string, re: RegExp]> = [
  ['vegan', /\b(vegan|plant based)\b/g],
  ['vegetarian', /\b(vegetarian|veggie|meatless)\b/g],
];

const MEAL_WORDS = /\b(breakfast|brunch|lunch|dinner|supper|late night|late)\b/g;
const CATEGORY_WORDS = /\b(drinks?|beverages?|cocktails?|desserts?|sweets?)\b/g;

const STOP_PHRASES =
  /\b(somewhere|some place|someplace|a place|places?|restaurants?|spots?|options?|recommend(?:ation)?s?|what|which|where|can i|could i|i want|i need|show me|find me|find|give me|looking for|is there|are there|any|good|best|for me|for us|please|to eat|eat|get|have|dishes|dish|items?|food)\b/g;

function toNumber(s: string): number {
  return WORD_NUMBERS[s] ?? Number(s);
}

/**
 * Extracts structured constraints from a free-text menu question. Rules
 * rather than an LLM: fast, deterministic and testable; vectors cannot do
 * arithmetic, so prices and budgets must become numbers before retrieval.
 */
export function parseQuery(query: string, knownNeighborhoods: string[] = []): ParsedQuery {
  let q = ` ${query.toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ')} `;
  const out: ParsedQuery = {
    original: query,
    text: '',
    subject: '',
    priceMaxCents: null,
    perPersonCents: null,
    partySize: null,
    priceLevel: null,
    openNow: false,
    meal: null,
    dietary: [],
    softTags: [],
    neighborhood: null,
    category: null,
  };
  const strip = (re: RegExp) => {
    q = q.replace(re, ' ');
  };

  // Party size: "for 2", "for two people", "party of 4", "2 people".
  const party =
    /\b(?:for|party of|group of|table for)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|a couple)\b(?:\s*(?:people|persons|ppl|guests|of us|adults))?/.exec(q) ??
    /\b(\d{1,2}|two|three|four|five|six)\s+(?:people|persons|ppl|guests|adults)\b/.exec(q);
  if (party?.[1]) {
    out.partySize = toNumber(party[1].replace('a couple', 'couple'));
  }

  // Per-person budget: "$30 per person", "30 a head", "$60 for 2", "budget of 100 for 4 people".
  const pp = new RegExp(`\\$?\\s*${NUM}\\s*(?:dollars|usd|bucks)?\\s*(?:per person|a person|each|per head|a head|pp|/person)\\b`).exec(q);
  const total = new RegExp(
    `(?:budget(?: of| is)?|under|below|less than|max(?:imum)?|up to|within|<)?\\s*\\$\\s*${NUM}\\s*(?:dollars|usd|bucks)?\\s*(?:total\\s*)?(?:for|between)\\s+(?:the\\s+)?(\\d{1,2}|two|three|four|five|six|a couple)\\b(?:\\s*(?:people|persons|of us|guests))?`,
  ).exec(q);
  if (pp?.[1]) {
    out.perPersonCents = Math.round(Number(pp[1]) * 100);
    strip(new RegExp(pp[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  } else if (total?.[1] && total[2]) {
    const n = toNumber(total[2].replace('a couple', 'couple'));
    out.partySize = n;
    out.perPersonCents = Math.round((Number(total[1]) * 100) / n);
    strip(new RegExp(total[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }

  // Dish price cap: "under $5", "below 10 dollars", "less than $12", "$8 or less", "< $20".
  if (out.perPersonCents == null) {
    const cap =
      new RegExp(`\\b(?:under|below|less than|cheaper than|no more than|max(?:imum)?|up to|within|at most)\\s*\\$?\\s*${NUM}\\s*(?:dollars|usd|bucks)?`).exec(q) ??
      new RegExp(`<\\s*\\$?\\s*${NUM}`).exec(q) ??
      new RegExp(`\\$\\s*${NUM}\\s*(?:or less|or under|or below|max)`).exec(q);
    if (cap?.[1]) {
      out.priceMaxCents = Math.round(Number(cap[1]) * 100);
      strip(new RegExp(cap[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
  }
  if (party) strip(new RegExp(party[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  if (/\b(open now|open right now|right now|currently open|open at the moment|still open|open tonight|open late)\b/.test(q)) {
    out.openNow = true;
    strip(/\b(open now|open right now|right now|currently open|open at the moment|still open|open tonight|open late|open)\b/g);
  }

  const meal = /\b(breakfast|brunch|lunch|dinner|supper|late night|late-night)\b/.exec(q);
  if (meal?.[1]) {
    out.meal = meal[1].startsWith('late') ? 'late' : meal[1] === 'brunch' ? 'breakfast' : meal[1] === 'supper' ? 'dinner' : (meal[1] as Meal);
  }

  for (const [tag, re] of DIETARY) {
    if (re.test(q)) out.dietary.push(tag);
  }
  for (const intent of INTENTS) {
    if (intent.re.test(q)) {
      if (intent.softTags) out.softTags.push(...intent.softTags.filter((t) => !out.softTags.includes(t)));
      if (intent.priceLevel) out.priceLevel = intent.priceLevel;
      if (intent.strip) strip(intent.re);
    }
    intent.re.lastIndex = 0;
  }

  if (/\b(drinks?|beverages?|cocktails?)\b/.test(q)) out.category = 'drink';
  else if (/\b(desserts?|sweets?)\b/.test(q)) out.category = 'dessert';

  // Neighbourhood only when phrased as a location, so "Silver Lake Ramen" stays a name query.
  for (const n of [...knownNeighborhoods].sort((a, b) => b.length - a.length)) {
    const key = searchText(n);
    const variants = [key, key.replace(/ /g, '')];
    for (const v of variants) {
      const re = new RegExp(`\\b(?:in|near|around|at|by)\\s+(?:the\\s+)?${v.replace(/ /g, '\\s*')}\\b`);
      if (re.test(searchText(q))) {
        out.neighborhood = n;
        q = searchText(q).replace(re, ' ');
        break;
      }
    }
    if (out.neighborhood) break;
  }

  out.text = searchText(q.replace(STOP_PHRASES, ' ').replace(/\$/g, ' '))
    .replace(/\b(and|or|a|an|the|with|of|in|on|at|for|to|some|me|us|my|i|we|is|are|be)\b/g, ' ')
    .replace(/\b(under|below|less than|cheaper than|per person|people|persons|budget|total|max|dollars?|usd|bucks)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  let subject = ` ${out.text} `;
  for (const re of [MEAL_WORDS, CATEGORY_WORDS, ...DIETARY.map(([, r]) => r), ...INTENTS.map((i) => i.re)]) {
    subject = subject.replace(re, ' ');
    re.lastIndex = 0;
  }
  out.subject = subject.replace(/\b(do|you|have|serve|got|any|something|meal|meals|menu|after|before|being|feeling|like|really|very|want|need|would)\b/g, ' ').replace(/\s+/g, ' ').trim();
  return out;
}

export function hasHardConstraints(p: ParsedQuery): boolean {
  return p.priceMaxCents != null || p.perPersonCents != null || p.dietary.length > 0 || p.neighborhood != null || p.openNow;
}
