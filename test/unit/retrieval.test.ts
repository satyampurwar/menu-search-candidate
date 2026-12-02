import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { aggregateItemScores, rrf } from '../../src/core/retrieval/fusion.js';
import { hasHardConstraints, parseQuery } from '../../src/core/retrieval/queryParser.js';

describe('parseQuery', () => {
  it('turns a per-person budget into numbers', () => {
    const p = parseQuery('dinner for 2 under $30 per person');
    assert.equal(p.perPersonCents, 3000);
    assert.equal(p.partySize, 2);
    assert.equal(p.priceMaxCents, null);
    assert.equal(p.meal, 'dinner');
    assert.equal(p.text, 'dinner');
  });
  it('splits a total budget across the party', () => {
    const p = parseQuery('$40 for 2 people');
    assert.equal(p.perPersonCents, 2000);
    assert.equal(p.partySize, 2);
  });
  it('treats "under $X" without a party as a dish price cap', () => {
    const p = parseQuery('tacos under $5');
    assert.equal(p.priceMaxCents, 500);
    assert.equal(p.perPersonCents, null);
    assert.equal(p.text, 'tacos');
    assert.equal(parseQuery('drinks under $6').category, 'drink');
  });
  it('detects dietary, open-now, intent and neighbourhood constraints', () => {
    const p = parseQuery('vegan coffee in Silver Lake open right now', ['Silver Lake', 'Echo Park']);
    assert.deepEqual(p.dietary, ['vegan']);
    assert.equal(p.openNow, true);
    assert.equal(p.neighborhood, 'Silver Lake');
    assert.equal(p.text, 'vegan coffee');
    assert.ok(hasHardConstraints(p));

    assert.ok(parseQuery('a gentle meal after being unwell').softTags.includes('mild'));
    assert.equal(parseQuery('somewhere for a date night').priceLevel, 'high');
  });
  it('isolates the dish the question is about', () => {
    assert.equal(parseQuery('shrimp under 25 usd').subject, 'shrimp');
    assert.equal(parseQuery('vegan coffee in Silver Lake open right now', ['Silver Lake']).subject, 'coffee');
    assert.equal(parseQuery('do you have sushi?').subject, 'sushi');
    for (const q of ['vegan lunch', 'drinks under $6', 'dinner for 2 under $30 per person', 'a gentle meal after being unwell']) {
      assert.equal(parseQuery(q).subject, '', q);
    }
  });
  it('keeps a neighbourhood that is part of a name as text', () => {
    const p = parseQuery('silver lake ramen', ['Silver Lake']);
    assert.equal(p.neighborhood, null);
    assert.equal(hasHardConstraints(p), false);
  });
});

describe('fusion', () => {
  it('rewards ids that rank well in several lists', () => {
    const scores = rrf([
      { name: 'semantic', weight: 1, ids: ['a', 'b', 'c'] },
      { name: 'lexical', weight: 1, ids: ['b', 'a'] },
      { name: 'fuzzy', weight: 0.5, ids: ['c'] },
    ]);
    assert.ok(scores.get('a')!.score > scores.get('c')!.score);
    assert.deepEqual([...scores.get('b')!.sources].sort(), ['lexical', 'semantic']);
  });
  it('lets the best dish dominate a restaurant score', () => {
    assert.equal(aggregateItemScores([0.1, 0.4, 0.2]), 0.4 + 0.5 * 0.2 + 0.25 * 0.1);
    assert.equal(aggregateItemScores([]), 0);
  });
});
