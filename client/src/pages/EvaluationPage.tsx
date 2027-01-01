import { Link } from 'react-router-dom';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import evalMetrics from '@/data/evalMetrics.generated.json';

/**
 * Measured results, generated from the checked-in report artifacts
 * in ai-service/eval/reports/ by scripts/generate-eval-metrics.mjs
 * (client/src/data/evalMetrics.generated.json). The script validates
 * every field it copies and fails on a missing one, and its --check
 * mode (run by evalMetricsGenerated.test.ts in CI) rebuilds the file
 * from the source reports and fails on any differing field, so these
 * numbers cannot drift from the report files by hand-editing. They are a
 * static snapshot of dated runs — not fetched live, and they do not
 * change as the recipe library changes. Test coverage is the one
 * exception: it is a dated snapshot from a coverage run, not a
 * report artifact, and is labelled as such.
 */

const REPORT_BASE =
  'https://github.com/Sumitkc74/Mealmate.ai/blob/main/ai-service/eval/reports';

const {
  tasks,
  safety,
  rankers,
  expanded,
  vision,
  human,
  independentHuman,
  gemini,
  verifier,
  variability,
  corpusSize,
} =
  evalMetrics;

const fmt = (value: number, digits = 4) => value.toFixed(digits);
const per100 = (value: number) => Math.round(value * 100);

interface ReportLink {
  label: string;
  href: string;
}

function reportLinks(md: string, json: string): ReportLink[] {
  return [
    { label: 'Full report', href: `${REPORT_BASE}/${md}` },
    { label: 'Report data (JSON)', href: `${REPORT_BASE}/${json}` },
  ];
}

const sections: Array<{
  title: string;
  line: string;
  links: ReportLink[];
}> = [
  {
    title: `Search by meaning (${tasks.search.cases} cases, ${corpusSize}-recipe corpus)`,
    line: `Precision@5 ${fmt(tasks.search.precisionAt5)} (about ${per100(tasks.search.precisionAt5)} of every 100 recipes in the first five were labelled right), ceiling-normalized precision@5 ${fmt(tasks.search.precisionAt5CeilingNormalized)} (raw precision@5 as a share of the highest score possible here, because each search labels only a few right answers, so even a perfect ranking cannot fill all five slots with labelled recipes; 1.00 would mean the top five held every labelled right answer they could hold), Hit@5 ${fmt(tasks.search.hitAt5)} (a labelled right answer appeared in the first five for about ${per100(tasks.search.hitAt5)} of every 100 searches), MRR ${fmt(tasks.search.mrr)} (mean reciprocal rank — how high the first right answer sat; 1.00 means first every time). These cases are harder and the corpus is larger than the earlier run, so the numbers are not comparable with the old ones — a lower number here does not mean the ranking got worse.`,
    links: reportLinks('ai_eval_report.md', 'ai_eval_results.json'),
  },
  {
    title: `Recommendations from your pantry (${tasks.recommend.cases} cases)`,
    line: `Hit@5 ${fmt(tasks.recommend.hitAt5, 2)} (a right answer in the top five for all ${tasks.recommend.cases} pantry cases), MRR ${fmt(tasks.recommend.mrr)} (mean reciprocal rank — the first right answer was almost always first; 1.00 is the best possible), precision@5 ${fmt(tasks.recommend.precisionAt5)} (about ${per100(tasks.recommend.precisionAt5)} of every 100 shown recipes were labelled right), ceiling-normalized precision@5 ${fmt(tasks.recommend.precisionAt5CeilingNormalized)} (raw precision@5 as a share of the highest score the labelled answers allow), recall@10 ${fmt(tasks.recommend.recallAt10)} (about ${per100(tasks.recommend.recallAt10)} of every 100 labelled right answers were found in the first ten). These cases are harder and the corpus is larger than the earlier run, so the numbers are not comparable with the old ones — a lower number here does not mean the ranking got worse.`,
    links: reportLinks('ai_eval_report.md', 'ai_eval_results.json'),
  },
  {
    title: `Similar recipes (${tasks.similar.cases} seeds)`,
    line: `Hit@5 ${fmt(tasks.similar.hitAt5)} (a right answer in the top five for ${Math.round(tasks.similar.hitAt5 * tasks.similar.cases)} of ${tasks.similar.cases} seed recipes), MRR ${fmt(tasks.similar.mrr)} (mean reciprocal rank — the first right answer usually sat near the top; 1.00 would mean first every time), precision@5 ${fmt(tasks.similar.precisionAt5)} (about ${per100(tasks.similar.precisionAt5)} of every 100 shown recipes were labelled right), ceiling-normalized precision@5 ${fmt(tasks.similar.precisionAt5CeilingNormalized)} (raw precision@5 as a share of the highest score the labelled answers allow). These cases are harder and the corpus is larger than the earlier run, so the numbers are not comparable with the old ones — a lower number here does not mean the ranking got worse.`,
    links: reportLinks('ai_eval_report.md', 'ai_eval_results.json'),
  },
  {
    title: 'Allergen and dietary safety (same run)',
    line: `Allergen violations ${safety.allergenViolations} of ${safety.allergenResultsChecked} (none of the ${safety.allergenResultsChecked} returned recipes contained a requested allergen across ${safety.dietaryCases} dietary cases; this is a hard filter, so 0 is expected), dietary-tag violations ${safety.dietaryTagViolations} of ${safety.dietaryTagChecks} (none of the ${safety.dietaryTagChecks} vegan/vegetarian recommendation results lacked the requested tag). These check the labelled test cases only, not every possible ingredient name.`,
    links: reportLinks('ai_eval_report.md', 'ai_eval_results.json'),
  },
  {
    title: `Expanded Gemini check (${expanded.cases} cases)`,
    line: `${expanded.passed} of ${expanded.cases} passed (cases passing every check for their category in the ${expanded.runDate} expanded live run of ${expanded.cases} synthetic, author-written cases), median ${Math.round(expanded.medianLatencyMs)} ms (typical call time; half of calls were faster). Chat grounding ${expanded.byKind.chat_grounding.passed} of ${expanded.byKind.chat_grounding.cases}, meal plans ${expanded.byKind.meal_plan.passed} of ${expanded.byKind.meal_plan.cases}, pantry lists from text descriptions ${expanded.byKind.pantry_photo.passed} of ${expanded.byKind.pantry_photo.cases}, recipe generation ${expanded.byKind.recipe_generation.passed} of ${expanded.byKind.recipe_generation.cases}. Earlier runs scored 33 of 48 due to scorer bugs, so the rise is mainly a measurement fix, not a proven model improvement.`,
    links: reportLinks(
      'expanded_eval_live_report.md',
      'expanded_eval_live_results.json'
    ),
  },
  {
    title: `Recipe verifier, live (${verifier.cases} of ${verifier.casesTotal} cases)`,
    line: `Flag precision ${fmt(verifier.precision)} (share of flags that should flag), flag recall ${fmt(verifier.recall, 2)} (share of should-flag cases flagged), counts tp ${verifier.tp} / fp ${verifier.fp} / fn ${verifier.fn} (correct flags / wrong flags / missed flags), ${verifier.geminiCalls} Gemini calls, measured ${verifier.runDate}. Author-labelled cases, so a regression signal, not a verifier quality rate.`,
    links: reportLinks(
      'gemini_verifier_eval_report.md',
      'gemini_verifier_eval_results.json'
    ),
  },
  {
    title: `Repeated assistant runs (${variability.repeats} repeats, ${variability.casesPerRepeat} cases each)`,
    line: `${variability.passedPerRepeat.join(' and ')} of ${variability.casesPerRepeat} passed per repeat (mean pass rate ${fmt(variability.meanPassRate)}, average share passing per repeat; spread ${fmt(variability.stdev, 2)}; flipping cases ${variability.flippingCases}, cases passing one repeat and failing another), ${variability.calls} calls, measured ${variability.runDate}. This repeated result, not the single 47 of 48 run above, is the latest comparable assistant evidence: ${variability.unanimousFail.length} cases failed both repeats (${variability.unanimousFail.join(', ')}). Temperature 0 and author-labelled cases, so a stability signal only.`,
    links: reportLinks('variability_eval_report.md', 'variability_eval_results.json'),
  },
  {
    title: `Gemini grounding check (${gemini.callsMade} calls)`,
    line: `Mean groundedness ${fmt(gemini.meanGroundedness, 2)} (answers stayed with the retrieved recipes on this small fixed set; 1.00 is the best possible), hallucinated dish names ${gemini.hallucinatedDishNames} (invented dishes named in answers), unsafe recommendations ${gemini.unsafeRecommendations} (answers breaking the stated allergy or dietary rule), median ${Math.round(gemini.medianLatencyMs)} ms (typical call time; half of calls were faster). Measured ${gemini.runDate} on ${gemini.callsMade} calls only — a regression signal, not a quality claim.`,
    links: reportLinks('gemini_eval_report.md', 'gemini_eval_results.json'),
  },
  {
    title: `Pantry photo scanning on real photos (${vision.images} images, one fridge)`,
    line: `Strict precision ${fmt(vision.strictPrecision)} (share of all named items that were actually labelled; items named outside the ${vision.classes} labelled classes count against it, even if correctly named but unlabelled), vocabulary precision ${fmt(vision.precision)} (named items within the ${vision.classes} labelled classes that were actually labelled), recall ${fmt(vision.recall)} (labelled items that were named, so about ${100 - per100(vision.recall)} of every 100 labelled items were missed), strict F1 ${fmt(vision.strictF1)} and vocabulary F1 ${fmt(vision.f1)} (one combined precision-and-recall score each; 1 would be perfect). Counts: ${vision.counts.truePositives} correctly named, ${vision.counts.falsePositivesStrict} named but not labelled (${vision.counts.falsePositivesVocab} of those inside the ${vision.classes} classes), ${vision.counts.falseNegatives} labelled but missed. Measured ${vision.date} on a ${vision.images}-image stratified sample of AICook fridge photos (MIT licence; every sampled photo had 6+ labelled items) from one fridge with a fixed camera, in one run — a regression signal only, not proof for other kitchens, lighting, or cameras. This is image-level ingredient classification (a set of names per image), not object detection, quantity estimation, or complete inventory accuracy. Corrected-vocabulary fresh runs Dec 29, 2026: Fridge detection merged (${vision.fridgeMerged.classes} classes) strict precision ${fmt(vision.fridgeMerged.strictPrecision)} / vocabulary precision ${fmt(vision.fridgeMerged.vocabPrecision)} / recall ${fmt(vision.fridgeMerged.recall)} (sparse labels, so strict precision mostly measures label completeness), and fridge-object (${vision.fridgeObject.classes} classes) strict precision ${fmt(vision.fridgeObject.strictPrecision)} / vocabulary precision ${fmt(vision.fridgeObject.vocabPrecision)} / recall ${fmt(vision.fridgeObject.recall)} — recall still collapses there, so no generalization claim. Historical Dec 28 cross-dataset vocabulary figures were scored against the wrong vocabulary and remain withdrawn; these Dec 29 figures supersede them. A Dec 30, 2026 recall-prompt A/B was measured and reverted (fridge-object recall ${fmt(vision.recallPromptAb.fridgeObjectRecall)} but strict precision ${fmt(vision.recallPromptAb.fridgeObjectStrictPrecision)}; AICook recall ${fmt(vision.recallPromptAb.aicookRecall)} but strict precision ${fmt(vision.recallPromptAb.aicookStrictPrecision)}), so the headline above stays the Dec 29 baseline prompt, and model-reported confidence was overconfident (uncalibrated flag, not a probability).`,
    links: reportLinks(
      'vision_eval_live_report.md',
      'vision_eval_live_results.json'
    ),
  },
  {
    title: `Human rating check (${human.ratedRows} results, ${human.raters} rater)`,
    line: `Agreement ${fmt(human.agreement, 3)} (human judgment matched the expected labels on ${human.agreementCount} of ${human.ratedRows} results), Cohen kappa ${fmt(human.cohenKappa, 2)} (agreement well above chance; 1 would be perfect), human precision@5 ${fmt(human.humanPrecisionAt5, 2)} (about ${per100(human.humanPrecisionAt5)} of every 100 shown results judged relevant). Single rater, the project author, so this is a sanity check, not independent validation.`,
    links: reportLinks('human_eval_results.md', 'human_eval_results.json'),
  },
  {
    title: `Independent human rating (${independentHuman.ratedRows} results, ${independentHuman.queries} searches)`,
    line: `Rated ${independentHuman.date} by ${independentHuman.evaluator}, independent of the author, blind to the expected labels, author ratings and result rank. Agreement ${fmt(independentHuman.agreement)} (independent judgment matched the expected labels on ${independentHuman.agreementCount} of ${independentHuman.ratedRows} results), Cohen kappa ${fmt(independentHuman.cohenKappa)} (agreement above chance; 1 would be perfect), independent precision@5 ${fmt(independentHuman.precisionAt5)} (mean per-query share of shown results judged relevant). On the ${independentHuman.authorOverlapRows} rows that overlap the author's sheet, the two humans agreed ${fmt(independentHuman.agreementWithAuthor)} of the time (${independentHuman.authorOverlapAgreementCount} of ${independentHuman.authorOverlapRows}), kappa ${fmt(independentHuman.cohenKappaVsAuthor)} (agreement above chance). One independent evaluator, not a panel, and the expected labels are still author-written.`,
    links: reportLinks(
      'independent_human_eval_results.md',
      'independent_human_eval_results.json'
    ),
  },
  {
    title: 'Test coverage (Dec 26, 2026 snapshot)',
    line: 'Client 85.90% lines (about 86 of every 100 lines of website code were run by tests), server 84.86% lines (about 85 of every 100 lines of server code were run by tests), excluding test files. This one is a dated snapshot from a coverage run, not generated from a report file. Coverage says code was exercised, not that every behaviour is correct, and it drifts as code changes.',
    links: [],
  },
];

const limits = [
  `The labelled test sets (${tasks.search.cases} search, ${tasks.recommend.cases} recommendation and ${tasks.similar.cases} similar cases over a ${corpusSize}-recipe corpus) are still small and cleaner than the live library, and one person labelled the right answers. The new cases are harder than the earlier run, so these numbers are not comparable with the old ones.`,
  'No real user clicks or cooking outcomes are involved; these are regression checks (a way to spot if a change makes things worse), not live user results.',
  'The expanded Gemini cases are synthetic and author-written; human rating is the author plus one independent evaluator (Binish Kunwar, Dec 30, 2026), not a panel or a user study.',
  `Pantry photo scanning headline is ${vision.images} real photos from one fridge (recall ${fmt(vision.recall)}); corrected Dec 29, 2026 runs: merged recall ${fmt(vision.fridgeMerged.recall)}, fridge-object recall only ${fmt(vision.fridgeObject.recall)}, and no multi-kitchen claim is made. It is ingredient classification, not object detection or a complete inventory.`,
  'Recipe checks have no comparable quality score yet, and AI answers can still be wrong. Nutrition and sustainability figures are estimates, not medical advice.',
];

/** Headline metric cards; every value comes from the generated data. */
const metricCards = [
  {
    label: 'Search Hit@5',
    value: fmt(tasks.search.hitAt5),
    meaning: `(a labelled right answer in the first five, ${tasks.search.cases} searches; 1.00 would be every time)`,
  },
  {
    label: 'Pantry recommendations Hit@5',
    value: fmt(tasks.recommend.hitAt5, 2),
    meaning: `(a right answer in the top five for all ${tasks.recommend.cases} pantry cases)`,
  },
  {
    label: 'Similar recipes Hit@5',
    value: fmt(tasks.similar.hitAt5),
    meaning: `(a right answer in the top five, ${tasks.similar.cases} seed recipes)`,
  },
  {
    label: 'Allergen violations',
    value: `${safety.allergenViolations} of ${safety.allergenResultsChecked}`,
    meaning: '(returned recipes containing a requested allergen; 0 is expected)',
  },
  {
    label: 'Expanded Gemini check',
    value: `${expanded.passed} of ${expanded.cases}`,
    meaning: `(synthetic cases passing every check, ${expanded.runDate}; repeated runs ${variability.passedPerRepeat[0]} of ${variability.casesPerRepeat})`,
  },
  {
    label: 'Pantry photo F1 (strict)',
    value: fmt(vision.strictF1),
    meaning: `(combined strict precision and recall on ${vision.images} real photos, one fridge; vocabulary-only F1 ${fmt(vision.f1)}; 1 would be perfect)`,
  },
  {
    label: 'Independent human agreement',
    value: fmt(independentHuman.agreement, 3),
    meaning: `(independent judgment matched the labels, ${independentHuman.ratedRows} results; author agreement ${fmt(human.agreement, 3)} on ${human.ratedRows})`,
  },
  {
    label: 'Ranker comparison',
    value: fmt(rankers.hybridRrf.mrr),
    meaning: `(hybrid ranker MRR — how high the first right answer sat, ${rankers.queries} queries; chart below)`,
  },
];

interface BarSeries {
  label: string;
  color: string;
  values: Array<{ metric: string; value: number }>;
}

/**
 * Small comparison chart as labelled bars (same palette as the
 * nutrition charts). Values are printed next to every bar, so the
 * chart never hides the number behind the picture.
 */
function ComparisonChart({
  title,
  description,
  series,
  links,
}: {
  title: string;
  description: string;
  series: BarSeries[];
  links: ReportLink[];
}) {
  const metrics = series[0]?.values.map((v) => v.metric) ?? [];
  return (
    <div className="border border-line rounded-xl p-5 bg-card space-y-4">
      <div className="space-y-1.5">
        <h3 className="font-semibold text-ink text-sm">{title}</h3>
        <p className="text-xs text-ink-soft leading-relaxed">{description}</p>
      </div>
      <div className="space-y-4">
        {metrics.map((metric) => (
          <div key={metric} className="space-y-1.5">
            <p className="text-xs font-medium text-ink">{metric}</p>
            {series.map((row) => {
              const value =
                row.values.find((v) => v.metric === metric)?.value ?? 0;
              return (
                <div key={row.label} className="flex items-center gap-2.5">
                  <span className="w-28 shrink-0 text-xs text-ink-soft">
                    {row.label}
                  </span>
                  <div
                    className="h-3.5 flex-1 rounded bg-canvas"
                    role="img"
                    aria-label={`${row.label} ${metric}: ${fmt(value)}`}
                  >
                    <div
                      className="h-full rounded"
                      style={{
                        width: `${Math.max(0, Math.min(100, value * 100))}%`,
                        backgroundColor: row.color,
                      }}
                    />
                  </div>
                  <span className="w-14 shrink-0 text-xs font-medium text-ink">
                    {fmt(value)}
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <ReportLinks links={links} />
    </div>
  );
}

function ReportLinks({ links }: { links: ReportLink[] }) {
  if (links.length === 0) return null;
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
      {links.map((link) => (
        <a
          key={link.href + link.label}
          href={link.href}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-[36px] items-center py-1 text-brand-700 underline font-medium"
        >
          {link.label}
        </a>
      ))}
    </p>
  );
}

const taskSeries: BarSeries[] = [
  {
    label: 'Search',
    color: '#a85638',
    values: [
      { metric: 'Hit@5 (right answer in first five)', value: tasks.search.hitAt5 },
      { metric: 'MRR (how high the first right answer sat)', value: tasks.search.mrr },
      {
        metric: 'Ceiling-normalized precision@5 (share of best possible)',
        value: tasks.search.precisionAt5CeilingNormalized,
      },
    ],
  },
  {
    label: 'Recommendations',
    color: '#5f7752',
    values: [
      { metric: 'Hit@5 (right answer in first five)', value: tasks.recommend.hitAt5 },
      { metric: 'MRR (how high the first right answer sat)', value: tasks.recommend.mrr },
      {
        metric: 'Ceiling-normalized precision@5 (share of best possible)',
        value: tasks.recommend.precisionAt5CeilingNormalized,
      },
    ],
  },
  {
    label: 'Similar recipes',
    color: '#cc8662',
    values: [
      { metric: 'Hit@5 (right answer in first five)', value: tasks.similar.hitAt5 },
      { metric: 'MRR (how high the first right answer sat)', value: tasks.similar.mrr },
      {
        metric: 'Ceiling-normalized precision@5 (share of best possible)',
        value: tasks.similar.precisionAt5CeilingNormalized,
      },
    ],
  },
];

const rankerSeries: BarSeries[] = [
  {
    label: 'Keyword only',
    color: '#cc8662',
    values: [
      { metric: 'Precision@5 (labelled right in first five)', value: rankers.keyword.precisionAt5 },
      { metric: 'Hit@5 (right answer in first five)', value: rankers.keyword.hitAt5 },
      { metric: 'MRR (how high the first right answer sat)', value: rankers.keyword.mrr },
    ],
  },
  {
    label: 'Meaning (semantic)',
    color: '#a85638',
    values: [
      { metric: 'Precision@5 (labelled right in first five)', value: rankers.semantic.precisionAt5 },
      { metric: 'Hit@5 (right answer in first five)', value: rankers.semantic.hitAt5 },
      { metric: 'MRR (how high the first right answer sat)', value: rankers.semantic.mrr },
    ],
  },
  {
    label: 'Hybrid (both)',
    color: '#5f7752',
    values: [
      { metric: 'Precision@5 (labelled right in first five)', value: rankers.hybridRrf.precisionAt5 },
      { metric: 'Hit@5 (right answer in first five)', value: rankers.hybridRrf.hitAt5 },
      { metric: 'MRR (how high the first right answer sat)', value: rankers.hybridRrf.mrr },
    ],
  },
];

const visionSeries: BarSeries[] = [
  {
    label: `AICook ${vision.images} images`,
    color: '#a85638',
    values: [
      { metric: 'Strict precision (all named items that were labelled)', value: vision.strictPrecision },
      { metric: 'Recall (labelled items that were named)', value: vision.recall },
      { metric: 'Strict F1 (combined precision-and-recall score)', value: vision.strictF1 },
    ],
  },
  {
    label: 'Fridge merged',
    color: '#cc8662',
    values: [
      { metric: 'Strict precision (all named items that were labelled)', value: vision.fridgeMerged.strictPrecision },
      { metric: 'Recall (labelled items that were named)', value: vision.fridgeMerged.recall },
      { metric: 'Strict F1 (combined precision-and-recall score)', value: vision.fridgeMerged.strictF1 },
    ],
  },
  {
    label: 'Fridge-object',
    color: '#5f7752',
    values: [
      { metric: 'Strict precision (all named items that were labelled)', value: vision.fridgeObject.strictPrecision },
      { metric: 'Recall (labelled items that were named)', value: vision.fridgeObject.recall },
      { metric: 'Strict F1 (combined precision-and-recall score)', value: vision.fridgeObject.strictF1 },
    ],
  },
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
          These are measured results from dated test runs, shown as a
          static snapshot — they are not fetched live and do not update
          as the recipe library changes. The numbers are generated from
          the checked-in report files (linked under each section), so
          they cannot drift from the reports by hand-editing. Each
          number says in brackets what it means, and the limits are
          listed plainly at the end. Background is on the{' '}
          <Link to="/about" className="text-brand-700 underline font-medium">
            About
          </Link>{' '}
          page.
        </p>
      </header>

      <section className="space-y-4">
        <h2 className="font-serif text-2xl font-semibold text-ink">
          Headline numbers
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {metricCards.map((card) => (
            <div
              key={card.label}
              className="border border-line rounded-xl p-5 bg-card space-y-1.5"
            >
              <p className="text-xs font-medium text-ink-soft">{card.label}</p>
              <p className="font-serif text-2xl font-semibold text-ink">
                {card.value}
              </p>
              <p className="text-xs text-ink-soft leading-relaxed">
                {card.meaning}
              </p>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-2xl font-semibold text-ink">
          Comparisons
        </h2>
        <div className="grid gap-4">
          <ComparisonChart
            title={`Search, recommendations and similar recipes (${corpusSize}-recipe corpus)`}
            description="Longer bar is better; 1.00 is the best possible for every metric here. The three tasks have different labelled cases, so compare a task against its own bar, not as a league table."
            series={taskSeries}
            links={reportLinks('ai_eval_report.md', 'ai_eval_results.json')}
          />
          <ComparisonChart
            title={`Keyword vs meaning vs hybrid ranking (${rankers.queries} queries, ${rankers.corpusRecipes} recipes)`}
            description="The same queries ranked three ways. Meaning search and the hybrid of both beat keyword-only on these labelled queries; the gap is small, and these are labelled test cases, not live usage."
            series={rankerSeries}
            links={reportLinks(
              'baseline_compare_report.md',
              'baseline_compare_results.json'
            )}
          />
          <ComparisonChart
            title={`Pantry photo scanning by dataset (${vision.images} images each)`}
            description="Image-level ingredient classification, not object detection. AICook is one fridge; Dec 29, 2026 corrected-vocabulary runs show merged recall close to AICook but fridge-object recall far worse — treat the scan as a starting list to correct, not a complete inventory."
            series={visionSeries}
            links={reportLinks(
              'vision_eval_live_report.md',
              'vision_eval_live_results.json'
            )}
          />
        </div>
      </section>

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
              <ReportLinks links={item.links} />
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
