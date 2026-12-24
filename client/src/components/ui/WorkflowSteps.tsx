import { Link } from 'react-router-dom';
import { cn } from '@/lib/cn';

export type WorkflowStep = 'pantry' | 'recipes' | 'planner' | 'grocery';

const STEPS: {
  id: WorkflowStep;
  to: string;
  label: string;
  description: string;
}[] = [
  {
    id: 'pantry',
    to: '/pantry',
    label: 'Pantry',
    description: 'Add what you have',
  },
  {
    id: 'recipes',
    to: '/recipes',
    label: 'Recipes',
    description: 'Choose meals',
  },
  {
    id: 'planner',
    to: '/planner',
    label: 'Planner',
    description: 'Build your week',
  },
  {
    id: 'grocery',
    to: '/grocery',
    label: 'Grocery',
    description: "Shop for what's missing",
  },
];

interface WorkflowStepsProps {
  current?: WorkflowStep;
  className?: string;
}

/**
 * The one path through MealMate, shown the same way everywhere so the
 * next step is never a guess: pantry → recipes → planner → grocery.
 */
export function WorkflowSteps({ current, className }: WorkflowStepsProps) {
  return (
    <nav aria-label="MealMate workflow" className={className}>
      <ol className="grid grid-cols-4 gap-1.5 sm:gap-2">
        {STEPS.map((step, index) => {
          const isCurrent = step.id === current;
          return (
            <li key={step.id}>
              <Link
                to={step.to}
                aria-current={isCurrent ? 'step' : undefined}
                className={cn(
                  'flex min-h-[52px] items-center gap-1.5 rounded-xl border px-2 py-2.5 transition-colors sm:gap-3 sm:px-3',
                  'focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
                  isCurrent
                    ? 'border-brand-300 bg-brand-50 text-brand-900'
                    : 'border-line bg-card text-ink-soft hover:border-brand-300 hover:text-ink'
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    'hidden h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold min-[420px]:flex',
                    isCurrent
                      ? 'bg-brand-600 text-white'
                      : 'bg-canvas-soft text-ink-soft'
                  )}
                >
                  {index + 1}
                </span>
                <span className="min-w-0">
                  <span className="block text-xs font-semibold leading-tight sm:text-sm">
                    {step.label}
                  </span>
                  <span className="mt-0.5 hidden text-xs leading-tight text-ink-mute sm:block">
                    {step.description}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
