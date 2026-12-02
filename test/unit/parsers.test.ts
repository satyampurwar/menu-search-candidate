import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseMenuCsv, repairRow } from '../../src/core/ingest/parsers/csv.js';
import { parseMenuText } from '../../src/core/ingest/parsers/menuText.js';

describe('repairRow', () => {
  it('rebuilds a row split by unquoted commas using address, hours and price anchors', () => {
    const fields =
      'Ramen House,2932 W Sunset Blvd, Silver Lake, Los Angeles, CA 90026,12:00-15:00, 17:30-23:00,Shoyu Ramen, classic,15,Soy tare, chicken'.split(
        ',',
      );
    assert.deepEqual(repairRow(fields), [
      'Ramen House',
      '2932 W Sunset Blvd, Silver Lake, Los Angeles, CA 90026',
      '12:00-15:00, 17:30-23:00',
      'Shoyu Ramen, classic',
      '15',
      'Soy tare, chicken',
    ]);
  });
  it('gives up when no address anchor exists', () => {
    assert.equal(repairRow(['Somewhere', 'no address', 'Dish', '10']), null);
  });
});

describe('parseMenuCsv', () => {
  it('skips tool preambles and footers and groups rows by restaurant', () => {
    const csv = [
      'Exported by MenuTool v2',
      '',
      'restaurant,address,hours,dish,price,description',
      'Taco Lupita,"123 Main St, Los Angeles, CA 90026",11-10,Carnitas Taco,$3.50,Slow-cooked pork',
      'Taco Lupita,"123 Main St, Los Angeles, CA 90026",11-10,Horchata,4,Rice drink',
      '-- end of export --',
    ].join('\n');
    const out = parseMenuCsv(csv);
    assert.equal(out.length, 1);
    assert.equal(out[0]!.name, 'Taco Lupita');
    assert.equal(out[0]!.hoursRaw, '11-10');
    assert.deepEqual(
      out[0]!.items.map((i) => [i.name, i.priceRaw]),
      [
        ['Carnitas Taco', '$3.50'],
        ['Horchata', '4'],
      ],
    );
  });
  it('rejects files without the expected header', () => {
    assert.throws(() => parseMenuCsv('a,b,c\n1,2,3'));
  });
});

describe('parseMenuText', () => {
  it('reads a single-restaurant menu with dot leaders and description lines', () => {
    const r = parseMenuText(
      [
        'Bella Nonna Trattoria',
        '412 Hyperion Ave, Los Angeles, CA 90027',
        'Hours: Tue-Sun 5pm-10pm',
        'Cacio e Pepe .... 18',
        'Pecorino, black pepper',
        'Steak Frites  32 + tax',
        '-- 1 of 2 --',
      ].join('\n'),
    )!;
    assert.equal(r.name, 'Bella Nonna Trattoria');
    assert.equal(r.address, '412 Hyperion Ave, Los Angeles, CA 90027');
    assert.equal(r.hoursRaw, 'Tue-Sun 5pm-10pm');
    assert.deepEqual(r.items, [
      { name: 'Cacio e Pepe', description: 'Pecorino, black pepper', priceRaw: '18' },
      { name: 'Steak Frites', description: '', priceRaw: '32 + tax' },
    ]);
  });
});
