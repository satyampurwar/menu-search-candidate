import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isOpenAt, parseHours } from '../../src/core/menu/hours.js';
import { formatCents, median, parsePriceCents } from '../../src/core/menu/price.js';
import { fixMojibake, normKey, searchText } from '../../src/core/menu/text.js';

const TZ = 'America/Los_Angeles';

describe('parsePriceCents', () => {
  it('reads the price formats found in the seed menus', () => {
    assert.equal(parsePriceCents('$4.50'), 450);
    assert.equal(parsePriceCents('18'), 1800);
    assert.equal(parsePriceCents('14.00 USD'), 1400);
    assert.equal(parsePriceCents('32 + tax'), 3200);
    assert.equal(parsePriceCents('12,5'), 1250);
  });
  it('returns null when there is no amount', () => {
    assert.equal(parsePriceCents(''), null);
    assert.equal(parsePriceCents('market price'), null);
    assert.equal(parsePriceCents(null), null);
  });
  it('formats and aggregates cents', () => {
    assert.equal(formatCents(1800), '$18');
    assert.equal(formatCents(450), '$4.50');
    assert.equal(median([300, 1300, 1500]), 1300);
    assert.equal(median([1000, 2000]), 1500);
    assert.equal(median([]), null);
  });
});

describe('parseHours', () => {
  it('reads ranges without am/pm the way menus write them', () => {
    assert.deepEqual(parseHours('11-10')!.mon, [[660, 1320]]);
    assert.deepEqual(parseHours('12:00-15:00, 17:30-23:00')!.tue, [
      [720, 900],
      [1050, 1380],
    ]);
  });
  it('handles day specs, closed days and overnight ranges', () => {
    const h = parseHours('Hours: Tue-Sat 5pm-1am, Closed Mon')!;
    assert.deepEqual(h.fri, [[1020, 1500]]);
    assert.deepEqual(h.mon, []);
    assert.deepEqual(h.sun, []);
  });
  it('returns null (unknown, not closed) for unparseable text', () => {
    assert.equal(parseHours('call for hours'), null);
    assert.equal(parseHours(''), null);
  });
  it('evaluates open-now in the tenant timezone, including after midnight', () => {
    const h = parseHours('Daily 5pm-1am');
    assert.equal(isOpenAt(h, new Date('2026-03-12T19:30:00-07:00'), TZ), true);
    assert.equal(isOpenAt(h, new Date('2026-03-13T00:30:00-07:00'), TZ), true);
    assert.equal(isOpenAt(h, new Date('2026-03-12T12:30:00-07:00'), TZ), false);
    assert.equal(isOpenAt(null, new Date(), TZ), null);
  });
});

describe('text helpers', () => {
  it('repairs UTF-8 decoded as Latin-1 without touching correct text', () => {
    assert.equal(fixMojibake('CafÃ© LumiÃ¨re'), 'Café Lumière');
    assert.equal(fixMojibake('Café Lumière'), 'Café Lumière');
  });
  it('normalises names for search and dedupe', () => {
    assert.equal(searchText("Bella Nonna's Trattoria"), 'bella nonnas trattoria');
    assert.equal(normKey('Café Lumière'), normKey('Cafe Lumiere'));
  });
});
