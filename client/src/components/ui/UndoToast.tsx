import { useCallback, useEffect, useRef, useState } from 'react';

export interface UndoToastState {
  message: string;
  onUndo: () => void;
}

/**
 * One undoable action at a time. Showing a new toast replaces the
 * previous one (its undo window closes), and the toast dismisses
 * itself after `timeoutMs` so it never blocks the page.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useUndoToast(timeoutMs = 8000) {
  const [toast, setToast] = useState<UndoToastState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dismiss = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setToast(null);
  }, []);

  const showUndo = useCallback(
    (message: string, onUndo: () => void) => {
      if (timer.current) clearTimeout(timer.current);
      setToast({ message, onUndo });
      timer.current = setTimeout(() => setToast(null), timeoutMs);
    },
    [timeoutMs]
  );

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  return { toast, showUndo, dismiss };
}

export function UndoToast({
  toast,
  onDismiss,
}: {
  toast: UndoToastState | null;
  onDismiss: () => void;
}) {
  if (!toast) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-x-4 bottom-24 z-50 mx-auto flex max-w-md items-center justify-between gap-3 rounded-full border border-line bg-ink px-4 py-2.5 text-canvas shadow-soft md:bottom-6"
    >
      <span className="min-w-0 truncate text-sm font-medium">
        {toast.message}
      </span>
      <span className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={() => {
            toast.onUndo();
            onDismiss();
          }}
          className="min-h-[36px] rounded-full px-3 text-sm font-semibold text-brand-200 underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-200"
        >
          Undo
        </button>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onDismiss}
          className="min-h-[36px] rounded-full px-2 text-sm text-canvas/80 hover:text-canvas focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-200"
        >
          ✕
        </button>
      </span>
    </div>
  );
}
