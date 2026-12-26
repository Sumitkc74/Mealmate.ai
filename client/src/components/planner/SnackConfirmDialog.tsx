import { useEffect } from 'react';
import { Button } from '@/components/ui/Button';

interface SnackConfirmDialogProps {
  title: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Warn-and-confirm for a full meal added to a Snacks box. */
export function SnackConfirmDialog({ title, onConfirm, onCancel }: SnackConfirmDialogProps) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onCancel();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Snack warning"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-md rounded-lg bg-card border border-line p-5 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-base font-semibold text-ink">Snack warning</h3>
        <p className="mt-2 text-sm text-ink-soft">
          <span className="font-medium text-ink">{title}</span> looks like a
          full meal. Add it as a snack anyway?
        </p>
        <div className="mt-5 flex flex-wrap justify-end gap-3">
          <Button variant="secondary" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="danger" size="sm" onClick={onConfirm}>
            Add anyway
          </Button>
        </div>
      </div>
    </div>
  );
}
