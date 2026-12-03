import { Button } from '@/components/ui/Button';
import type { MealPlanResponse } from '@/hooks/useAiPlanner';

interface Props {
  plan: MealPlanResponse | null | undefined;
  weekLabel?: string;
  disabled?: boolean;
}

export function ExportPlanPdfButton({ plan, weekLabel, disabled }: Props) {
  return (
    <Button
      type="button"
      variant="secondary"
      className="max-w-full whitespace-nowrap"
      disabled={disabled || !plan}
      onClick={() => {
        if (plan) {
          void import('@/lib/pdf').then((m) =>
            m.generateWeekPlanPdf(plan, weekLabel)
          );
        }
      }}
      aria-label="Download weekly meal plan as PDF"
    >
      Export PDF
    </Button>
  );
}
