import { Link } from 'react-router-dom';
import { usePageMetadata } from '@/hooks/usePageMetadata';

// Static snapshot of measured results (Dec 24–27, 2026 runs, as
// reported on the About page). Update only from a real run — these
// numbers are not fetched live and do not change with the library.
const sections = [
  {
    title: 'Search by meaning (75 cases, 134-recipe corpus)',
    line: 'Precision@5 0.3787 (about 38 of every 100 recipes in the first five were labelled right), ceiling-normalized precision@5 0.6593 (raw precision@5 as a share of the highest score possible here, because each search labels only a few right answers, so even a perfect ranking cannot fill all five slots with labelled recipes; 1.00 would mean the top five held every labelled right answer they could hold), Hit@5 0.9467 (a labelled right answer appeared in the first five for about 95 of every 100 searches), MRR 0.8446 (mean reciprocal rank — how high the first right answer sat; 1.00 means first every time). These cases are harder and the corpus is larger than the earlier run, so the numbers are not comparable with the old ones — a lower number here does not mean the ranking got worse.',
  },
  {
    title: 'Recommendations from your pantry (42 cases)',
    line: 'Hit@5 1.00 (a right answer in the top five for all 42 pantry cases), MRR 0.9484 (mean reciprocal rank — the first right answer was almost always first; 1.00 is the best possible), precision@5 0.4333 (about 43 of every 100 shown recipes were labelled right), ceiling-normalized precision@5 0.7008 (raw precision@5 as a share of the highest score the labelled answers allow), recall@10 0.7878 (about 79 of every 100 labelled right answers were found in the first ten). These cases are harder and the corpus is larger than the earlier run, so the numbers are not comparable with the old ones — a lower number here does not mean the ranking got worse.',
  },
  {
    title: 'Similar recipes (42 seeds)',
    line: 'Hit@5 0.8810 (a right answer in the top five for 37 of 42 seed recipes), MRR 0.7226 (mean reciprocal rank — the first right answer usually sat near the top; 1.00 would mean first every time), precision@5 0.3905 (about 39 of every 100 shown recipes were labelled right), ceiling-normalized precision@5 0.4992 (raw precision@5 as a share of the highest score the labelled answers allow). These cases are harder and the corpus is larger than the earlier run, so the numbers are not comparable with the old ones — a lower number here does not mean the ranking got worse.',
  },
  {
    title: 'Allergen and dietary safety (same run)',
    line: 'Allergen violations 0 of 272 (none of the 272 returned recipes contained a requested allergen across 18 dietary cases; this is a hard filter, so 0 is expected), dietary-tag violations 0 of 90 (none of the 90 vegan/vegetarian recommendation results lacked the requested tag). These check the labelled test cases only, not every possible ingredient name.',
  },
  {
    title: 'Expanded Gemini check (48 cases)',
    line: '47 of 48 passed (cases passing every check for their category in the Dec 26, 2026 expanded live run of 48 synthetic, author-written cases), median 1109 ms (typical call time; half of calls were faster). Chat grounding 12 of 12, meal plans 12 of 12, pantry lists from text descriptions 12 of 12, recipe generation 11 of 12. Earlier runs scored 33 of 48 due to scorer bugs, so the rise is mainly a measurement fix, not a proven model improvement.',
  },
  {
    title: 'Pantry photo scanning on real photos (120 images, one fridge)',
    line: 'Precision 0.9517 (named items within the 30 labelled classes that were actually labelled), recall 0.7102 (labelled items that were named, so about 29 of every 100 labelled items were missed), F1 0.8134 (one combined precision-and-recall score; 1 would be perfect). Measured Dec 27, 2026 on a 120-image stratified sample of AICook fridge photos (MIT licence; every sampled photo had 6+ labelled items) from one fridge with a fixed camera, in one run — a regression signal only, not proof for other kitchens, lighting, or cameras.',
  },
  {
    title: 'Human rating check (233 results, 1 rater)',
    line: 'Agreement 0.820 (human judgment matched the expected labels on 191 of 233 results), Cohen kappa 0.64 (agreement well above chance; 1 would be perfect), human precision@5 0.48 (about 48 of every 100 shown results judged relevant). Single rater, the project author, so this is a sanity check, not independent validation.',
  },
  {
    title: 'Test coverage (Dec 26, 2026 snapshot)',
    line: 'Client 85.90% lines (about 86 of every 100 lines of website code were run by tests), server 84.86% lines (about 85 of every 100 lines of server code were run by tests), excluding test files. Coverage says code was exercised, not that every behaviour is correct, and it drifts as code changes.',
  },
];

const limits = [
  'The labelled test sets (75 search, 42 recommendation and 42 similar cases over a 134-recipe corpus) are still small and cleaner than the live library, and one person labelled the right answers. The new cases are harder than the earlier run, so these numbers are not comparable with the old ones.',
  'No real user clicks or cooking outcomes are involved; these are regression checks (a way to spot if a change makes things worse), not live user results.',
  'The expanded Gemini cases are synthetic and author-written, and the human rating has a single rater.',
  'Pantry photo scanning was measured on 120 real photos from one fridge, so other kitchens may score worse — recall 0.7102 means items are missed.',
  'Recipe checks have no comparable quality score yet, and AI answers can still be wrong. Nutrition and sustainability figures are estimates, not medical advice.',
];

export function EvaluationPage() {
  usePageMetadata({
    title: 'Evaluation | MealMate',
    description:
      'Measured MealMate results: search, recommendations, similar recipes, Gemini checks, pantry photo scanning, human rating, and test coverage, with honest limits.',
  });

  return (
    <div className="mx-auto max-w-4xl py-6 space-y-10 text-ink">
      <header className="border-b border-line pb-6 space-y-3">
        <p className="mm-eyebrow">Evaluation</p>
        <h1 className="font-serif text-4xl font-semibold tracking-tight text-ink">
          How MealMate is measured
        </h1>
        <p className="text-sm text-ink-soft leading-relaxed max-w-3xl">
          These are measured results from dated test runs (Dec 24–27,
          2026), shown as a static snapshot — they are not fetched live
          and do not update as the recipe library changes. Each number
          says in brackets what it means, and the limits are listed
          plainly at the end. Background is on the{' '}
          <Link to="/about" className="text-brand-700 underline font-medium">
            About
          </Link>{' '}
          page.
        </p>
      </header>

      <section className="space-y-4">
        <h2 className="font-serif text-2xl font-semibold text-ink">
          Measured results
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {sections.map((item) => (
            <div
              key={item.title}
              className="border border-line rounded-xl p-5 bg-card space-y-1.5"
            >
              <h3 className="font-semibold text-ink text-sm">{item.title}</h3>
              <p className="text-xs text-ink-soft leading-relaxed">{item.line}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-2xl font-semibold text-ink">
          Limits, plainly
        </h2>
        <div className="border border-line rounded-xl p-5 bg-card">
          <ul className="list-disc space-y-2 pl-5 text-sm text-ink-soft leading-relaxed">
            {limits.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
