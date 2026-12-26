import { ALLERGEN_HIERARCHY, findAllergyConflict } from '@/lib/allergens';
import { findDietaryConflict } from '@/lib/dietary';

/**
 * Safety screening for ingredient substitutions (mirrors:
 * server/src/utils/substitutionSafety.ts and the screening in
 * ai-service/app/knowledge_graph.py — keep the rule in sync).
 *
 * The substitute text is what the user would add, so it is always
 * screened against saved allergies and hard dietary rules. The notes
 * are screened too, but only where they tell the user to add or use
 * something ("requires extra egg", "made from sheep's milk", "serve
 * with grated parmesan"): a comparison like "whips like egg whites"
 * must not hide aquafaba from an egg-allergic user. The context label
 * is screened as well ("sheep-dairy" names what it is), with the
 * matchers' negation handling keeping "dairy-free" / "egg substitute"
 * safe.
 */
export interface SubstitutionLike {
  substitute: string;
  context?: string;
  notes?: string;
}

const DIRECTIVE =
  /\b(requires?|needs?|add|adding|use|using|mix|stir|whisk|fold|top|serve|garnish|made from|made with|contains?|with)\b/i;

/** Note clauses that instruct adding/using an ingredient. */
export function substitutionInstructionTexts(notes: string | undefined): string[] {
  if (!notes) return [];
  return notes
    .split(/[.;]/)
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0 && DIRECTIVE.test(clause));
}

/** Every text of a substitution that must pass allergy/diet screening. */
export function substitutionScreenTexts(sub: SubstitutionLike): string[] {
  return [
    sub.substitute,
    ...(sub.context ? [sub.context] : []),
    ...substitutionInstructionTexts(sub.notes),
  ].filter((t) => t && t.trim());
}

/**
 * True when a substitution is safe to show this user: no saved
 * allergy conflict and no hard dietary conflict in the substitute,
 * its context label, or any instruction in its notes. Soft dietary
 * preferences never block (findDietaryConflict only enforces hard
 * rules).
 */
export function isSubstitutionSafe(
  sub: SubstitutionLike,
  allergies: string[],
  dietaryPreferences: string[]
): boolean {
  const texts = substitutionScreenTexts(sub);
  return (
    !findAllergyConflict(texts, allergies) &&
    !findDietaryConflict(texts, dietaryPreferences)
  );
}

export interface SubstitutionAllergenWarning {
  /** Plain-English allergen name, e.g. "tree nuts". */
  allergen: string;
  /** The text that triggered it, e.g. "almond flour". */
  matchedText: string;
  /** True when it matches one of the user's saved allergies. */
  saved: boolean;
  /** Ready-to-show plain-English warning. */
  message: string;
}

// Canonical allergen groups to warn about on a substitute itself,
// whether or not the user saved that allergy: swapping butter for
// cashew cream trades dairy for tree nuts, and a user who never saved
// a nut allergy still needs that named before they cook for someone
// else. Gluten/wheat are one warning; "nuts" would duplicate
// tree-nuts/peanuts, so it is not listed separately. Mustard, celery
// and sulfites match themselves (see lib/allergens).
const WARNING_GROUPS: Array<{ label: string; allergyTerms: string[] }> = [
  { label: 'dairy (milk)', allergyTerms: ['dairy'] },
  { label: 'wheat/gluten', allergyTerms: ['gluten'] },
  { label: 'soy', allergyTerms: ['soy'] },
  { label: 'tree nuts', allergyTerms: ['tree-nuts'] },
  { label: 'peanuts', allergyTerms: ['peanuts'] },
  { label: 'egg', allergyTerms: ['eggs'] },
  { label: 'fish', allergyTerms: ['fish'] },
  { label: 'shellfish', allergyTerms: ['shellfish'] },
  { label: 'sesame', allergyTerms: ['sesame'] },
  { label: 'mustard', allergyTerms: ['mustard'] },
  { label: 'celery', allergyTerms: ['celery'] },
  { label: 'sulfites', allergyTerms: ['sulfite', 'sulfites', 'sulphite'] },
];

/** True when a saved allergy covers this warning group. */
function savedCovers(savedAllergies: string[], allergyTerms: string[]): boolean {
  const groupTerms = new Set<string>();
  for (const term of allergyTerms) {
    groupTerms.add(term);
    for (const member of ALLERGEN_HIERARCHY[term] ?? []) groupTerms.add(member);
  }
  return savedAllergies.some((saved) => {
    const norm = saved.toLowerCase().trim();
    if (groupTerms.has(norm)) return true;
    // A saved group ("nuts") covers a warning group when they share a
    // concrete member (almond is in both "nuts" and "tree-nuts").
    return (ALLERGEN_HIERARCHY[norm] ?? []).some((m) => groupTerms.has(m));
  });
}

/**
 * Allergen-specific warnings for one substitution: every major
 * allergen the substitute (or an instruction in its notes) itself
 * contains, named in plain English. Screening (`isSubstitutionSafe`)
 * already hides swaps conflicting with saved allergies; these
 * warnings cover the allergens a swap introduces that the user may
 * not have saved, including implied ones whose name never says so
 * (pecorino = dairy, tahini/hummus = sesame, ghee = dairy even when
 * labelled lactose-free, almond/cashew = tree nuts, tamari = soy).
 * Plant milks/creams and qualified flours do not false-warn
 * (coconut milk is not dairy, almond flour is not wheat), and
 * explicitly gluten-free oats do not warn, while ordinary oats warn
 * about wheat cross-contact. Never claims a swap is allergen-free:
 * an empty list only means no known allergen was named in the text.
 */
export function substitutionAllergenWarnings(
  sub: SubstitutionLike,
  savedAllergies: string[] = []
): SubstitutionAllergenWarning[] {
  const texts = substitutionScreenTexts(sub);
  const warnings: SubstitutionAllergenWarning[] = [];
  for (const group of WARNING_GROUPS) {
    const conflict = findAllergyConflict(texts, group.allergyTerms);
    if (!conflict) continue;
    const saved = savedCovers(savedAllergies, group.allergyTerms);
    warnings.push({
      allergen: group.label,
      matchedText: conflict.ingredient,
      saved,
      message: saved
        ? `Warning: this swap contains ${group.label} (${conflict.ingredient}), which matches your saved allergy. Do not use it without checking every label yourself.`
        : `Contains ${group.label} (${conflict.ingredient}). Check the label yourself, especially if cooking for someone with a ${group.label} allergy.`,
    });
  }
  // Oats are commonly cross-contaminated with wheat unless certified
  // gluten-free; the name alone does not say so.
  const oatText = texts.find(
    (t) => /\boats?\b/i.test(t) && !/gluten[- ]free/i.test(t)
  );
  if (oatText && !warnings.some((w) => w.allergen === 'wheat/gluten')) {
    const saved = savedCovers(savedAllergies, ['gluten']);
    warnings.push({
      allergen: 'wheat/gluten',
      matchedText: oatText,
      saved,
      message: saved
        ? 'Warning: oats can be cross-contaminated with wheat/gluten unless certified gluten-free, which matches your saved allergy. Check the label yourself.'
        : 'Oats can be cross-contaminated with wheat/gluten unless certified gluten-free. Check the label yourself, especially if cooking for someone with a wheat/gluten allergy.',
    });
  }
  return warnings;
}
