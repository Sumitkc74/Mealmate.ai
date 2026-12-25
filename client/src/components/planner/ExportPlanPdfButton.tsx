import { Button } from '@/components/ui/Button';
import type { MealPlanResponse } from '@/hooks/useAiPlanner';

interface Props {
  plan: MealPlanResponse | null | undefined;
  weekLabel?: string;
  disabled?: boolean;
  size?: 'sm' | 'md' | 'lg';
}

export function ExportPlanPdfButton({ plan, weekLabel, disabled, size }: Props) {
  return (
    <Button
      type="button"
      variant="secondary"
      size={size}
      className="max-w-full whitespace-nowrap"
      disabled={disabled || !plan}
      onClick={() => {
        if (plan) {
          void import('@/lib/pdf').then((m) =>
            m.generateWeekPlanPdf(plan, weekLabel)
          );
        }
      }}
      aria-label="Export PDF — download weekly meal plan as PDF"
    >
      Export PDF
    </Button>
  );
}
