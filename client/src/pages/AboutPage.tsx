import { Link } from 'react-router-dom';
import { usePageMetadata } from '@/hooks/usePageMetadata';

const stack = [
  {
    title: 'Frontend',
    line: 'React 18 and TypeScript, built with Vite. Tailwind CSS for styling, TanStack Query and Zustand for state, React Router for pages, Recharts for nutrition charts, React DnD for drag-and-drop planning, and Framer Motion for animation. It also works as an installable PWA with offline caching.',
  },
  {
    title: 'Backend',
    line: 'Node.js with Express and TypeScript. Zod validates every request, sessions use a signed JWT in an httpOnly cookie, and Socket.IO pushes live planner and grocery updates to other tabs and devices. Helmet, rate limiting, structured Pino logs, and Prometheus metrics cover security and monitoring.',
  },
  {
    title: 'AI service',
    line: 'A separate Python service built with FastAPI. Recipe recommendations blend TF-IDF, LSA (scikit-learn), and collaborative signals, and retrieval uses a scikit-learn LSA embedder. Google Gemini powers the cooking assistant, AI meal-plan generation, recipe verification, and pantry photo scanning, with local heuristic fallbacks when it is unavailable.',
  },
  {
    title: 'Database and hosting',
    line: 'MongoDB Atlas stores accounts, recipes, pantry items, meal plans, and grocery lists. The website is hosted on Vercel, the API and AI service run on Render, and account emails go through Resend. Recipe photos come from Wikimedia Commons with per-photo credits.',
  },
  {
    title: 'Testing and CI',
    line: 'Vitest and Testing Library cover the frontend, Jest and Supertest the API, and pytest the AI service. GitHub Actions runs all three suites plus recommender and RAG quality evaluations on every push.',
  },
];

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
          grocery list, and nutrition tracking, with AI help along the way.
          Guests can try the non-AI features right away; their data stays in
          the browser and moves to their account when they sign in.
        </p>
      </header>

      <section className="space-y-4">
        <h2 className="font-serif text-2xl font-semibold text-ink">How it fits together</h2>
        <p className="text-sm text-ink-soft leading-relaxed">
          You add what is in your pantry, pick recipes that use it, and drop
          them into the planner. The planner turns into a grocery list that
          marks what you already have, and the nutrition page totals the
          week. The AI service sits behind the API and handles
          recommendations, similar recipes, ingredient swaps, and the
          cooking assistant.
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-2xl font-semibold text-ink">Tools and technologies</h2>
        <div className="grid md:grid-cols-2 gap-4">
          {stack.map((item) => (
            <div key={item.title} className="border border-line rounded-xl p-4 bg-card space-y-1">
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

      <section className="space-y-3">
        <h2 className="font-serif text-2xl font-semibold text-ink">The team</h2>
        <p className="text-sm text-ink-soft leading-relaxed">
          MealMate is a CS628 masters project (Team T03) at City University
          of Seattle, built by Sumit K C, Thao Bui, and Vishal Krishna
          Kumar. The source code is on{' '}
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
