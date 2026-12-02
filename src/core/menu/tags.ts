import { searchText } from './text.js';

export type Category = 'main' | 'side' | 'drink' | 'dessert' | 'bakery';

const DIETARY_RULES: Array<[tag: string, re: RegExp]> = [
  ['vegan', /\bvegan\b/],
  ['vegetarian', /\bvegetarian\b|\bvegan\b/],
  ['spicy', /\bspicy\b|\bchilli oil\b|\bsichuan\b/],
  ['mild', /\bmild\b/],
  ['light', /\blight\b/],
  ['delicate', /\bdelicate\b/],
  ['plain', /\bplain\b/],
  ['clean', /\bclean\b/],
  ['simple', /\bsimple\b/],
  ['refreshing', /\brefreshing\b|\bcrisp\b/],
  ['cold', /\bserved cold\b|\bchilled\b|\bcold\b|\biced\b/],
  ['raw', /\braw\b/],
  ['rich', /\brich\b|\bhearty\b/],
  ['handmade', /\bhand ?made\b|\bhand rolled\b|\bhouse made\b/],
  ['soup', /\bsoup\b|\bbroth\b|\bchowder\b/],
  ['no-added-sugar', /\bno added sugar\b/],
];

export function dietaryTags(name: string, description: string): string[] {
  const text = ` ${searchText(`${name} ${description}`)} `;
  return DIETARY_RULES.filter(([, re]) => re.test(text)).map(([t]) => t);
}

const DRINK =
  /\b(coffee|cortado|flat white|pour over|cold brew|latte|espresso|drip|tea|horchata|lemonade|margarita|negroni|wine|beer|agua|jamaica|ca phe|juice|soda|muscadet|sancerre|cotes du rhone|by the bottle|cocktail)\b/;
const DESSERT = /\b(tiramisu|tart|tatin|churros|babka|che ba mau|dessert|custard|cake|gelato|ice cream)\b/;
const BAKERY = /\b(croissant|morning bun|banana bread|pastry|bagel)\b/;
const SIDE = /\b(steamed jasmine rice|sticky rice|^rice$|guacamole|chips|seaweed salad|miso soup|elote)\b/;

export function categorize(name: string, description: string): Category {
  const n = searchText(name);
  const all = searchText(`${name} ${description}`);
  if (DRINK.test(n) || /\bby the bottle\b/.test(all)) return 'drink';
  if (DESSERT.test(n)) return 'dessert';
  if (BAKERY.test(n)) return 'bakery';
  if (SIDE.test(n) || /^plain$/.test(searchText(description))) return 'side';
  return 'main';
}
