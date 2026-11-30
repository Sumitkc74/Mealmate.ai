import type { ReactNode } from 'react';
import { Alert } from '@/components/ui/Alert';
import { useDismissibleHint } from '@/hooks/useDismissibleHint';

/**
 * A first-time hint: a small closable info box. Shows until dismissed for
 * the given stable key (stored on the account when signed in, session-only
 * for guests). Use for explanations that are too long to sit on the page
 * permanently — the page keeps one short line, the rest lives here.
 */
export function DismissibleHint({
  hintKey,
  className,
  children,
}: {
  hintKey: string;
  className?: string;
  children: ReactNode;
}) {
  const { visible, dismiss } = useDismissibleHint(hintKey);
  if (!visible) return null;
  return (
    <Alert variant="info" className={className}>
      <span className="flex w-full items-start justify-between gap-2">
        <span className="min-w-0 flex-1">{children}</span>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss hint"
          className="shrink-0 rounded-md px-1 text-base font-semibold leading-none hover:text-ink"
        >
          ×
        </button>
      </span>
    </Alert>
  );
}
