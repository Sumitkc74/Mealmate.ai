# MealMate Client

React + Vite + TypeScript + TailwindCSS frontend.

## Scripts

```bash
npm install        # install deps
npm run dev        # start dev server (http://localhost:3000)
npm run build      # production build to ./build
npm run preview    # preview production build
npm run lint       # ESLint
npm run typecheck  # TS type check
npm test           # Vitest
```

## Stack

- React 18 + TypeScript (strict)
- Vite 5
- TailwindCSS 3
- React Router v6
- TanStack React Query
- Zustand (state)
- Axios
- React DnD (drag-and-drop meal planner)
- Recharts (nutrition charts)
- Vitest + React Testing Library

## Env

Copy `.env.example` → `.env` and adjust as needed.

## Current state (6 Dec 2026)

464 Vitest tests (59 files). Guest mode keeps non-AI data locally and migrates on sign-in; navbar order Recipes, Planner, Pantry, Grocery; Favorites filter on Recipes; recipe delete is admin-only (users suggest edits); grocery portions with Total / 1-portion toggle; per-page guided tour; service worker auto-updates and reloads once on new deploy. Live: https://mealmate-ai-three.vercel.app/ (Vercel, auto-deploys).
