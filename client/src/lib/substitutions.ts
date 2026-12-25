import { findAllergyConflict } from '@/lib/allergens';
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
