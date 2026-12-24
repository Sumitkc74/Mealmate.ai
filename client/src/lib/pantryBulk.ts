import type { PantryItem } from '@/types';
import { suggestPantryCategory } from '@/lib/pantryItems';
import { SHELF_LIFE_ESTIMATES } from '@/components/pantry/pantryMeta';

const BULK_UNITS: Record<string, string> = {
  g:'g', gram:'g', grams:'g', gm:'g', kg:'kg', kilogram:'kg', kilograms:'kg',
  mg:'mg', ml:'ml', milliliter:'ml', milliliters:'ml', millilitre:'ml', millilitres:'ml',
  l:'l', liter:'l', liters:'l', litre:'l', litres:'l', cup:'cup', cups:'cup',
  tbsp:'tbsp', tablespoon:'tbsp', tablespoons:'tbsp', tsp:'tsp', teaspoon:'tsp', teaspoons:'tsp',
  oz:'oz', ounce:'oz', ounces:'oz', lb:'lb', lbs:'lb', pound:'lb', pounds:'lb',
  pc:'pcs', pcs:'pcs', piece:'pcs', pieces:'pcs', can:'can', cans:'can',
  bottle:'bottle', bottles:'bottle', btl:'bottle', bag:'bag', bags:'bag',
  box:'box', boxes:'box', pack:'pack', packs:'pack', packet:'pack', packets:'pack',
  bunch:'bunch', bunches:'bunch', head:'head', heads:'head', clove:'clove', cloves:'clove',
  stalk:'stalk', stalks:'stalk', slice:'slice', slices:'slice', loaf:'loaf', loaves:'loaf',
  jar:'jar', jars:'jar', carton:'carton', cartons:'carton', block:'block', blocks:'block',
  dozen:'dozen',
};
const WORD_NUMBERS: Record<string, number> = {
  a:1, an:1, one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8,
  nine:9, ten:10, eleven:11, twelve:12, half:0.5,
};
const QTY_RE = String.raw`(\d+\s+\d+\s*/\s*\d+|\d+\s*/\s*\d+|\d+(?:\.\d+)?|[½¼¾⅓⅔⅛⅜⅝⅞])`;
const FRACTIONS: Record<string, number> = {'½':.5,'¼':.25,'¾':.75,'⅓':1/3,'⅔':2/3,'⅛':.125,'⅜':.375,'⅝':.625,'⅞':.875};

function qtyValue(raw: string): number {
  const t = raw.trim();
  if (FRACTIONS[t] !== undefined) return FRACTIONS[t]!;
  const mixed = t.match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)$/);
  if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  const frac = t.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (frac) return Number(frac[1]) / Number(frac[2]);
  return Number(t);
}
function fmtQty(n: number): string { return String(Math.round(n * 100) / 100); }

function bulkCategory(name: string): string {
  return suggestPantryCategory(name) ?? 'other';
}

/**
 * Parse pasted lines into pantry items, one item per line. Handles
 * "2 kg rice", "500g pasta", "1/2 cup milk", "eggs x12", "milk 1 l",
 * "three tomatoes" and plain names. Unparseable lines are skipped.
 */
export function parseBulkPantryLines(text: string): PantryItem[] {
  const now = new Date().toISOString();
  const items: PantryItem[] = [];
  for (const rawLine of text.split(/[\n;]+/)) {
    const line = rawLine.trim().replace(/^[-*•·]\s*/, '').replace(/^\[\s?[x ]?\]\s*/i, '').replace(/^\d+[.)]\s*/, '').trim();
    if (!line) continue;
    let quantity: string | undefined;
    let unit: string | undefined;
    let name = '';

    // Trailing parenthetical amount: "milk (1 l)"
    const paren = line.match(new RegExp(String.raw`^(.*?)\s*\(\s*${QTY_RE}\s*([a-zA-Z]+)?\s*\)$`));
    if (paren) {
      name = paren[1]!; quantity = fmtQty(qtyValue(paren[2]!));
      unit = paren[3] ? BULK_UNITS[paren[3].toLowerCase()] : undefined;
    }
    // Leading amount: "2 kg rice", "500g pasta", "3 tomatoes", "a dozen eggs"
    if (!name) {
      const lead = line.match(new RegExp(String.raw`^${QTY_RE}\s*([a-zA-Z]+)?\s+(?:of\s+)?(.+)$`));
      const wordLead = line.match(/^(a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half)\s+(?:([a-zA-Z]+)\s+(?:of\s+)?)?(.+)$/i);
      if (lead && (!lead[2] || BULK_UNITS[lead[2].toLowerCase()])) {
        quantity = fmtQty(qtyValue(lead[1]!));
        unit = lead[2] ? BULK_UNITS[lead[2].toLowerCase()] : undefined;
        name = lead[3]!;
      } else if (wordLead && (!wordLead[2] || BULK_UNITS[wordLead[2].toLowerCase()])) {
        quantity = fmtQty(WORD_NUMBERS[wordLead[1]!.toLowerCase()]!);
        unit = wordLead[2] ? BULK_UNITS[wordLead[2].toLowerCase()] : undefined;
        name = wordLead[3]!;
      }
    }
    // Trailing amount: "rice 2 kg", "eggs x12", "milk - 1 l", "eggs 12"
    if (!name) {
      const trail = line.match(new RegExp(String.raw`^(.+?)[\s\-–—:]+(?:x\s*)?${QTY_RE}\s*([a-zA-Z]+)?$`, 'i'));
      if (trail && (!trail[3] || BULK_UNITS[trail[3].toLowerCase()])) {
        name = trail[1]!; quantity = fmtQty(qtyValue(trail[2]!));
        unit = trail[3] ? BULK_UNITS[trail[3].toLowerCase()] : undefined;
      }
    }
    if (!name) name = line;
    if (unit === 'dozen') { quantity = fmtQty(Number(quantity ?? 1) * 12); unit = 'pcs'; }
    name = name.replace(/\s+/g, ' ').replace(/[,.:]+$/, '').trim().toLowerCase();
    if (!name || /^\d+$/.test(name)) continue;
    const category = bulkCategory(name);
    const days = SHELF_LIFE_ESTIMATES[category] ?? 14;
    items.push({
      ingredient: name, quantity, unit, category, addedAt: now,
      expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(),
    });
  }
  return items;
}
