import { Link } from 'react-router-dom';
import { usePageMetadata } from '@/hooks/usePageMetadata';

const stack = [
  {
    title: 'Frontend (the website you see)',
    line: 'React 18 and TypeScript, built with Vite. Tailwind CSS (Cascading Style Sheets) for styling, TanStack Query and Zustand for state, React Router for pages, Recharts for nutrition charts, React DnD (drag and drop) for planning, and Framer Motion for animation. It also works as an installable Progressive Web App (PWA) with offline caching.',
  },
  {
    title: 'Backend (the server)',
    line: 'Node.js with Express and TypeScript. Zod validates every request, sessions use a signed JSON Web Token (JWT) in an httpOnly cookie (a cookie JavaScript cannot read), and Socket.IO pushes live planner and grocery updates to other tabs and devices. Helmet, rate limiting, structured Pino logs, and Prometheus metrics cover security and monitoring.',
  },
  {
    title: 'Artificial intelligence (AI) service',
    line: 'A separate Python service built with FastAPI. Recipe recommendations blend term frequency–inverse document frequency (TF-IDF), latent semantic analysis (LSA, from scikit-learn), and collaborative signals, and retrieval uses a scikit-learn LSA embedder, and "Search by meaning" ranks recipes with that same index — no large language model (LLM) call, so guests can use it too. Google Gemini powers the cooking assistant, AI meal-plan generation, recipe verification, and pantry photo scanning, with local heuristic fallbacks when it is unavailable.',
  },
  {
    title: 'Database and hosting',
    line: 'MongoDB Atlas stores accounts, recipes, pantry items, meal plans, and grocery lists. The website is hosted on Vercel, the application programming interface (API) and AI service run on Render, and account emails go through Resend. Recipe photos come from Wikimedia Commons with per-photo credits.',
  },
  {
    title: 'Testing and continuous integration (CI)',
    line: 'Vitest and Testing Library cover the frontend, Jest and Supertest the API, and pytest the AI service. GitHub Actions runs all three suites plus recommender and retrieval-augmented generation (RAG) quality evaluations on every push.',
  },
];

const decisions = [
  {
    title: 'Guests first, with no data lost on sign-in',
    line: 'Guests use the pantry, planner, grocery list, and recipes without an account; their data stays in the browser (localStorage) and only AI features need sign-in. When a guest signs in, their recipes, plans, and pantry move to the account item by item. Only items that actually moved are removed from the browser — anything that fails stays put so a later sign-in can retry it, instead of being cleared and lost.',
  },
  {
    title: 'A rolling week on screen, Monday weeks in storage',
    line: 'The planner shows the next seven days starting today, because that is how people plan. Underneath, plans are still stored as Monday-to-Sunday weeks, so one screen can span two stored plans. The page resolves each displayed day from the stored week that owns it, and grocery lists, exports, and progress counts all read that same resolved view.',
  },
  {
    title: 'Adding library recipes never overwrites edits',
    line: 'New starter recipes are added with an insert-only seed: if a recipe with the same slug or title already exists, it is skipped. That means re-running the seed can add new recipes without undoing corrections or edits made in the live app.',
  },
  {
    title: 'Scheduled deletions are claimed before they run',
    line: 'Archived recipes and accounts marked for deletion are removed after a grace period, and cancelling during that period keeps them. When the time comes, a worker first claims the deletion in one atomic step, so a cancellation that lands after the claim cannot half-stop it, and two workers cannot delete the same thing twice. A claim also expires, so if a worker crashes mid-delete, a later run can reclaim and finish the job instead of leaving it stuck forever.',
  },
  {
    title: 'Rate limits that do not punish browsing',
    line: 'A shared rate limit once blocked ordinary recipe browsing, because many visitors arrive through the same hosting proxy address and one page load makes several read requests. Read-only requests are now exempt from the global limit, while writes, sign-in, and AI requests keep their own stricter limits.',
  },
];

// Measured by ai-service/eval/run_ai_eval.py over the labeled
// dataset (75 search / 42 recommend / 42 similar cases, 134-recipe
// corpus; harder cases than the earlier run, so not comparable
// with the old numbers), ai-service/eval/eval_rag.py (8 scenarios, no
// LLM key configured, so the local fallback suggestion text was
// measured) and ai-service/eval/eval_gemini.py (8 scenarios measured
// with Gemini by the project owner locally). Update only from a real run.
const measured = [
  {
    title: 'Search by meaning (75 descriptions)',
    line: 'Hit@5 0.9467 (a right answer in the top five for about 95 of every 100 descriptions), MRR 0.8446 (mean reciprocal rank — how high the first right answer sat; 1.00 means first every time), precision@5 0.3787 (about 38 of every 100 shown recipes were labelled right), ceiling-normalized precision@5 0.6593 (raw precision@5 as a share of the highest score the labelled answers allow), recall@10 0.7285 (about 73 of every 100 labelled right answers were found in the first ten).',
  },
  {
    title: 'Recommendations from your pantry (42 cases)',
    line: 'Hit@5 1.00 (a right answer in the top five for all 42 pantry cases), MRR 0.9484 (mean reciprocal rank — the first right answer was almost always first), precision@5 0.4333 (about 43 of every 100 shown recipes were labelled right), ceiling-normalized precision@5 0.7008 (raw precision@5 as a share of the highest score the labelled answers allow), recall@10 0.7878 (about 79 of every 100 labelled right answers were found in the first ten).',
  },
  {
    title: 'Human rating checks (author + independent evaluator)',
    line: 'Author (Dec 24, 2026, 233 results): agreement 0.82 (judgment matched the expected labels on 191 of 233), Cohen kappa 0.64 (agreement well above chance; 1 would be perfect), human precision@5 0.48 (about 48% of shown results judged relevant). Independent evaluator Binish Kunwar (Dec 30, 2026, 333 results, 75 searches, blind to labels and rank): agreement 0.7958 (matched expected labels on 265 of 333), kappa 0.5907 (agreement above chance), precision@5 0.5191 (mean per-query share judged relevant); on the 144 rows overlapping the author sheet the two humans agreed 0.8611 of the time (124 of 144), kappa 0.6965. One independent evaluator, not a panel.',
  },
  {
    title: 'Gemini answers (8 scenarios)',
    line: 'Groundedness 1.0 (every dish Gemini named was one retrieval had supplied), 0 hallucinated dish names, a retrieved dish named in 8 of 8 scenarios, and 0 unsafe allergen recommendations (Dec 24, 2026). A Dec 26 expanded live run (48 synthetic, author-written cases) passed 47 of 48 (cases passing every check for their category), median 1109 ms (typical call time): chat grounding 12 of 12, meal plans 12 of 12, pantry lists 12 of 12 with precision/recall 1.0 (every listed item expected / every expected item found; text descriptions, not real photos, so not a vision score), recipe generation 11 of 12 (only gen-05 failed; strict all-or-nothing ingredient list, not a safety rate). Earlier runs scored 33 of 48 due to scorer bugs, so the rise is mainly a measurement fix, not a proven model improvement. Real-photo vision — image-level ingredient classification, not object detection or a complete inventory (Dec 29, 2026, 120 AICook fridge photos, stratified sample, MIT licence): strict precision 0.8101 (share of all named items actually labelled; correctly named items outside the 31 labelled classes count against it), vocabulary precision 0.9387 (named items within the 31 labelled classes that were actually labelled), recall 0.7357 (labelled items named, so about 26% were missed), strict F1 0.7711 / vocabulary F1 0.8249 (combined precision/recall scores). One fridge, fixed camera, one run, so a regression signal only; corrected Dec 29, 2026 cross-dataset runs: merged recall 0.7307, fridge-object recall only 0.3831; a Dec 30, 2026 recall-prompt A/B raised recall but cut strict precision, so it was reverted and these Dec 29 figures remain the headline; repeated assistant runs passed 43 of 48 — see the Evaluation page for the latest evidence.',
  },
  {
    title: 'Similar recipes (42 seeds)',
    line: 'Hit@5 0.8810 (a right answer in the top five for 37 of 42 seed recipes), MRR 0.7226 (mean reciprocal rank — the first right answer usually sat near the top), precision@5 0.3905 (about 39 of every 100 shown recipes were labelled right), ceiling-normalized precision@5 0.4992 (raw precision@5 as a share of the highest score the labelled answers allow).',
  },
];

// Guided path for a first-time visitor (for example a recruiter with
// five minutes). Every step except the AI assistant works as a guest.
const demoSteps = [
  {
    title: 'Browse recipes and search by meaning',
    line: 'Open Recipes and try a description instead of a name — for example a spicy soup for a cold day. "Search by meaning" ranks the library with the local index, so it works without an account.',
    to: '/recipes',
    linkLabel: 'Open Recipes',
  },
  {
    title: 'Add a few pantry items',
    line: 'Add ingredients you already have. Recipe cards and suggestions use the pantry to show what you can cook now and what is missing.',
    to: '/pantry',
    linkLabel: 'Open Pantry',
  },
  {
    title: 'Plan the next seven days',
    line: 'Drag recipes into the rolling week, or use the fill controls. Past days are view-only, and portions can be set per planned meal.',
    to: '/planner',
    linkLabel: 'Open Planner',
  },
  {
    title: 'Check the grocery list',
    line: 'The list is built from the plan, marks what is already in the pantry, and shows only what is left to buy.',
    to: '/grocery',
    linkLabel: 'Open Grocery',
  },
  {
    title: 'See the nutrition totals',
    line: 'Weekly totals and averages come from the planned meals, with a clear warning when a recipe is missing nutrition data.',
    to: '/nutrition',
    linkLabel: 'Open Nutrition',
  },
  {
    title: 'Sign in for the AI features',
    line: 'The cooking assistant, AI week fill, recipe checks, and pantry photo scanning need an account. Anything you added as a guest moves to the account on sign-in instead of being lost.',
    to: '/register',
    linkLabel: 'Create an account',
  },
];

const team = [
  {
    name: 'Sumit K C',
    // Wording as stated on Sumit's portfolio.
    contribution:
      "Sumit's contribution: the RAG service, API connections, React pantry interface, and assistant integration",
  },
  { name: 'Thao Bui', contribution: null },
  { name: 'Vishal Krishna Kumar', contribution: null },
];

// Apart from Sumit's contribution above, the areas below are shared
// team work and are not attributed to individual members.
const sharedAreas = [
  {
    title: 'The website and guest experience',
    line: 'Recipe browsing, pantry, the rolling weekly planner, grocery lists, and nutrition pages — including guest mode, where data stays in the browser and moves to the account on sign-in.',
  },
  {
    title: 'The server and data',
    line: 'The API, accounts and sessions, the MongoDB database, live updates across tabs and devices, and scheduled deletion with a grace period for archived recipes and accounts.',
  },
  {
    title: 'The AI service',
    line: 'Recipe recommendations and similar recipes, the cooking assistant, AI meal-plan generation, recipe checks, and pantry photo scanning, with local fallbacks when the AI model is unavailable.',
  },
  {
    title: 'Testing and delivery',
    line: 'Tests across the website, server, and AI service, continuous integration on every push, hosting on Vercel and Render, and the project documentation.',
  },
];

function DiagramBox({
  title,
  line,
  accent = false,
}: {
  title: string;
  line: string;
  accent?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border p-5 ${
        accent ? 'border-brand-300 bg-canvas-soft' : 'border-line bg-card'
      }`}
    >
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      <p className="mt-1.5 text-xs leading-relaxed text-ink-soft">{line}</p>
    </div>
  );
}

function DiagramArrow({ label }: { label: string }) {
  return (
    <div aria-hidden="true" className="flex flex-col items-center py-2">
      <span className="text-[11px] font-medium text-brand-700">{label}</span>
      <svg
        viewBox="0 0 12 20"
        className="h-5 w-3 text-brand-700"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        <path d="M6 1v16M2 13l4 5 4-5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

export function AboutPage() {
  usePageMetadata({
    title: 'About | MealMate',
    description:
      'How MealMate is built: the tools and technologies behind the pantry, planner, grocery, nutrition, and AI features.',
  });

  return (
    <div className="mx-auto max-w-4xl py-6 space-y-10 text-ink">
      <header className="border-b border-line pb-6 space-y-3">
        <p className="mm-eyebrow">About the project</p>
        <h1 className="font-serif text-4xl font-semibold tracking-tight text-ink">
          How MealMate is built
        </h1>
        <p className="text-sm text-ink-soft leading-relaxed max-w-3xl">
          MealMate connects your pantry to recipes, a weekly meal planner, a
          grocery list, and nutrition tracking, with artificial intelligence
          (AI) help along the way. Guests can try the non-AI features right
          away; their data stays in the browser and moves to their account
          when they sign in.
        </p>
      </header>

      <section className="space-y-4">
        <h2 className="font-serif text-2xl font-semibold text-ink">
          Try the demo in about five minutes
        </h2>
        <p className="text-sm text-ink-soft leading-relaxed">
          No account is needed for the first five steps. The app runs on
          free-tier hosting, so the first load after a quiet period can
          take a while while the server wakes up; after that it responds
          normally.
        </p>
        <ol className="space-y-4">
          {demoSteps.map((step, index) => (
            <li
              key={step.title}
              className="border border-line rounded-xl p-5 bg-card space-y-1.5"
            >
              <h3 className="font-semibold text-ink text-sm">
                {index + 1}. {step.title}
              </h3>
              <p className="text-xs text-ink-soft leading-relaxed">{step.line}</p>
              <Link
                to={step.to}
                className="inline-flex min-h-[36px] items-center py-1 text-xs text-brand-700 underline font-medium"
              >
                {step.linkLabel}
              </Link>
            </li>
          ))}
        </ol>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-2xl font-semibold text-ink">How it fits together</h2>
        <p className="text-sm text-ink-soft leading-relaxed">
          You add what is in your pantry, pick recipes that use it, and drop
          them into the planner. The planner turns into a grocery list that
          marks what you already have, and the nutrition page totals the
          week. The AI service sits behind the application programming
          interface (API) and handles recommendations, similar recipes,
          ingredient swaps, and the cooking assistant.
        </p>
        <figure
          aria-label="Architecture diagram: your browser talks to the MealMate API server, which reads and writes the MongoDB Atlas database and calls the AI service; outside services provide email, recipe photos, and the Gemini model."
          className="rounded-2xl border border-line bg-canvas p-5 sm:p-6"
        >
          <div className="mx-auto max-w-xl">
            <DiagramBox
              accent
              title="Your browser"
              line="The React website. Guest pantry, plans, and recipes are kept in browser storage until sign-in."
            />
            <DiagramArrow label="web requests" />
            <DiagramBox
              accent
              title="MealMate API server (Render)"
              line="Express and TypeScript. Checks sign-in, validates requests, and pushes live updates to your other tabs and devices."
            />
          </div>
          <div className="mt-5 grid gap-5 md:grid-cols-3">
            <DiagramBox
              title="Database (MongoDB Atlas)"
              line="Accounts, recipes, pantry items, meal plans, and grocery lists."
            />
            <DiagramBox
              title="AI service (Render)"
              line="Python and FastAPI. Recommendations, similar recipes, swaps, and the cooking assistant."
            />
            <DiagramBox
              title="Outside services"
              line="Resend sends account email, Wikimedia Commons provides recipe photos, and Google Gemini powers the AI features."
            />
          </div>
          <figcaption className="mt-5 text-center text-xs text-ink-mute">
            The website itself is hosted on Vercel. The browser never talks
            to the database or the AI service directly — everything goes
            through the API server.
          </figcaption>
        </figure>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-2xl font-semibold text-ink">Tools and technologies</h2>
        <div className="grid md:grid-cols-2 gap-4">
          {stack.map((item) => (
            <div key={item.title} className="border border-line rounded-xl p-5 bg-card space-y-1.5">
              <h3 className="font-semibold text-ink text-sm">{item.title}</h3>
              <p className="text-xs text-ink-soft leading-relaxed">{item.line}</p>
            </div>
          ))}
        </div>
        <p className="text-sm text-ink-soft leading-relaxed">
          Full open-source credits are on the{' '}
          <Link to="/attributions" className="text-brand-700 underline font-medium">
            Licenses &amp; Attribution
          </Link>{' '}
          page.
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-2xl font-semibold text-ink">
          Challenges and decisions
        </h2>
        <div className="space-y-4">
          {decisions.map((item) => (
            <div key={item.title} className="border border-line rounded-xl p-5 bg-card space-y-1.5">
              <h3 className="font-semibold text-ink text-sm">{item.title}</h3>
              <p className="text-xs text-ink-soft leading-relaxed">{item.line}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-2xl font-semibold text-ink">
          How the AI is measured
        </h2>
        <p className="text-sm text-ink-soft leading-relaxed">
          The search, recommendation, and similar-recipe features are scored
          against a labeled test set (75 search descriptions, 42 pantry
          cases, and 42 similar-recipe cases over the 134-recipe test
          collection), and the check reruns in continuous integration (CI)
          on every push. The numbers below are from the latest measured
          run of that test set, published in full with the code. The new
          cases are harder and the collection is larger than the earlier
          run, so these numbers are not comparable with the old ones — a
          lower number here does not mean the ranking got worse.
        </p>
        <div className="grid md:grid-cols-3 gap-4">
          {measured.map((item) => (
            <div
              key={item.title}
              className="border border-line rounded-xl p-5 bg-card space-y-1.5"
            >
              <h3 className="font-semibold text-ink text-sm">{item.title}</h3>
              <p className="text-xs text-ink-soft leading-relaxed">{item.line}</p>
            </div>
          ))}
        </div>
        <p className="text-sm text-ink-soft leading-relaxed">
          How to read these: hit@5 (how often a right answer appears in the
          first five results) is the headline reliability number; mean
          reciprocal rank (MRR) rewards putting the first right answer
          higher (1.00 means it was first every time); precision@5 is the
          share of the first five slots that were labeled right, and it
          looks low partly because each case labels only a few right
          answers, so other sensible recipes count against it — the
          ceiling-normalized precision@5 next to it is raw precision@5 as
          a share of the highest score those labels allow; recall@10 is the
          share of all labeled right answers found in the first ten.
          Call latency is recorded in the published report, but it varies
          by machine, excludes network and sign-in time, and is not a
          promise about live page speed, so no latency figure is quoted
          here.
        </p>
        <p className="text-sm text-ink-soft leading-relaxed">
          Safety in the same run: across 18 dietary test cases, 0 of 272
          returned recipes contained a requested allergen (a hard
          filter, so 0 is expected), and 0 of 90 vegan/vegetarian tag
          checks returned a recipe without the requested tag. Grounding,
          measured separately: In 8
          retrieval scenarios (including vegan and vegetarian requests),
          every retrieved recipe shared a pantry ingredient, no retrieved
          recipe contained a scenario allergen, and the suggestion named
          a retrieved recipe every time with 0 hallucinated dish names
          (dishes named that retrieval never supplied). That run had no
          AI model key configured, so it measured the local fallback
          suggestion text. Gemini itself was measured separately the
          same day in 8 fixed scenarios (8 capped calls, temperature 0):
          groundedness 1.0 (every dish named was one retrieval had
          supplied), 0 hallucinated dish names, a retrieved dish named
          in all 8 scenarios, and 0 unsafe allergen recommendations.
          Eight scenarios do not prove the model never invents a dish,
          ingredient, or nutrition claim, and invented ingredients or
          quantities in prose are not measured yet.
        </p>
        <p className="text-sm text-ink-soft leading-relaxed">
          Limits, plainly: the test collection is small (134 recipes) and
          cleaner than the live library, one person labeled the right
          answers, and no real user clicks or cooking outcomes are
          involved. Treat these as a regression check (a way to spot if a
          change makes things worse), not as live user results. The
          labeled test also covers only search, recommendations, and
          similar recipes: the Gemini checks above are small synthetic
          runs, recipe checks have no comparable quality score, and AI
          answers can be wrong. Pantry photo scanning was measured on
          real photos — 120 AICook fridge photos from one fridge
          (strict precision 0.8101 [all named items counted], vocabulary precision 0.9387 [only the 31 labelled classes counted], recall 0.7357, Dec 29, 2026) —
          so it is a one-fridge check, not proof for other
          kitchens, lighting, or cameras, and about 29% of labelled
          items were missed. Sustainability
          figures are rough published-average estimates, and nutrition
          values are estimates, not medical advice.
        </p>
        <p className="text-sm text-ink-soft leading-relaxed">
          All of these numbers together, with what each one means, are
          on the{' '}
          <Link to="/evaluation" className="text-brand-700 underline font-medium">
            Evaluation
          </Link>{' '}
          page.
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-2xl font-semibold text-ink">
          Performance and reliability
        </h2>
        <div className="space-y-4">
          <div className="border border-line rounded-xl p-5 bg-card space-y-1.5">
            <h3 className="font-semibold text-ink text-sm">
              The core app keeps working when AI does not
            </h3>
            <p className="text-xs text-ink-soft leading-relaxed">
              Recipes, pantry, planner, grocery, and nutrition do not
              depend on the AI model. If the AI service or Gemini is
              unavailable, recommendations, planning help, and the
              assistant fall back to local rules where that is safe, and
              features that truly need the model say so instead of
              inventing a result. The server health check reports this
              honestly: database down is an outage, AI down is a
              degraded-but-working state.
            </p>
          </div>
          <div className="border border-line rounded-xl p-5 bg-card space-y-1.5">
            <h3 className="font-semibold text-ink text-sm">
              Fast where it is measured, honest where it is not
            </h3>
            <p className="text-xs text-ink-soft leading-relaxed">
              The search and recommendation numbers above include how
              long one call takes inside the AI service (median and
              p95). Live page speed also depends on free-tier hosting
              waking up and on your connection, so no live speed figure
              is claimed here. The website caches read-only recipe data
              for repeat visits and works as an installable app with
              offline caching.
            </p>
          </div>
          <div className="border border-line rounded-xl p-5 bg-card space-y-1.5">
            <h3 className="font-semibold text-ink text-sm">
              Checked on every change
            </h3>
            <p className="text-xs text-ink-soft leading-relaxed">
              Continuous integration (CI) runs the website, server, and
              AI test suites plus the AI evaluations on every push, and
              the current status is public on{' '}
              <a
                href="https://github.com/Sumitkc74/Mealmate.ai/actions"
                target="_blank"
                rel="noreferrer"
                className="text-brand-700 underline font-medium"
              >
                GitHub Actions
              </a>
              . Test coverage re-measured in full on Dec 26, 2026: the website
              (client, 810 tests passed, excluding test files) was 85.90% lines, 85.90%
              statements, 76.98% functions, and 80.54% branches; the
              server (853 tests
              passed) was 84.86% lines, 81.88% statements, 85.34%
              functions, and 69.31% branches (about 69 of every 100
              decision paths were taken); the AI service, also
              re-measured in full on Dec 25, 2026 (449 tests passed),
              was 81.11% statements (about 81 of every 100 statements
              were run by tests) and 68.09% branches (about 68 of
              every 100 decision paths were taken). Reproduce it with{' '}
              <code>cd client &amp;&amp; npm run test:coverage -- --minWorkers=1 --maxWorkers=1</code>,{' '}
              <code>cd server &amp;&amp; npm run test:coverage -- --runInBand</code>, and{' '}
              <code>cd ai-service &amp;&amp; pytest --cov=app --cov-branch</code>.
              It is a dated snapshot, so it will drift as code changes;
              the project README lists the same figures.
            </p>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-2xl font-semibold text-ink">The team</h2>
        <p className="text-sm text-ink-soft leading-relaxed">
          MealMate is a CS628 (Software Architecture) masters project (Team
          T03) at City University of Seattle, built by Sumit K C, Thao Bui,
          and Vishal Krishna Kumar.
        </p>
        <div className="grid gap-4 sm:grid-cols-3">
          {team.map((member) => (
            <div
              key={member.name}
              className="border border-line rounded-xl p-5 bg-card space-y-1.5"
            >
              <h3 className="font-semibold text-ink text-sm">{member.name}</h3>
              <p className="text-xs text-ink-soft leading-relaxed">
                CS628 Team T03 · City University of Seattle
              </p>
              {member.contribution ? (
                <p className="text-xs text-ink-soft leading-relaxed">
                  {member.contribution}
                </p>
              ) : null}
            </div>
          ))}
        </div>
        <h3 className="font-semibold text-ink text-sm">
          What the team built together
        </h3>
        <div className="grid md:grid-cols-2 gap-4">
          {sharedAreas.map((item) => (
            <div
              key={item.title}
              className="border border-line rounded-xl p-5 bg-card space-y-1.5"
            >
              <h4 className="font-semibold text-ink text-sm">{item.title}</h4>
              <p className="text-xs text-ink-soft leading-relaxed">{item.line}</p>
            </div>
          ))}
        </div>
        <p className="text-sm text-ink-soft leading-relaxed">
          Apart from Sumit&apos;s contribution above, these areas were
          built and reviewed as shared team work. The source code is on{' '}
          <a
            href="https://github.com/Sumitkc74/Mealmate.ai"
            target="_blank"
            rel="noreferrer"
            className="text-brand-700 underline font-medium"
          >
            GitHub
          </a>
          .
        </p>
      </section>
    </div>
  );
}
