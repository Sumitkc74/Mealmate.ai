import { Button } from '@/components/ui/Button';
import type { GroceryItem } from '@/types';
import type { GroceryPortionView } from '@/lib/groceryGrouping';

interface Props {
  items: GroceryItem[];
  title?: string;
  disabled?: boolean;
  portionView?: GroceryPortionView;
}

export function ExportGroceryPdfButton({ items, title, disabled, portionView }: Props) {
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      disabled={disabled || items.length === 0}
      onClick={() =>
        void import('@/lib/pdf').then((m) =>
          m.generateGroceryListPdf(items, title, portionView)
        )
      }
      aria-label="Download grocery list as PDF"
    >
      Export PDF
    </Button>
  );
}
