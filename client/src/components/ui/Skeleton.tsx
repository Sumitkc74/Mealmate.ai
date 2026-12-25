import { cn } from '@/lib/cn';

interface SkeletonProps {
  className?: string;
}

export function Skeleton({ className }: SkeletonProps) {
  return (
    <div
      className={cn('animate-pulse rounded-md bg-line/70', className)}
      aria-hidden="true"
    />
  );
}

export function RecipeCardSkeleton() {
  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border border-line bg-card shadow-soft">
      <Skeleton className="aspect-[16/10] w-full rounded-none" />
      <div className="flex flex-col gap-2 p-4">
        <Skeleton className="h-5 w-3/4" />
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-5/6" />
        <Skeleton className="mt-2 h-3 w-1/2" />
      </div>
    </div>
  );
}

/**
 * Content-area placeholder while a lazy route chunk loads. The navbar
 * and tabs stay mounted around it, so navigation never blanks; the
 * skeleton mirrors a typical page (heading, subline, card grid) so
 * the layout does not jump when the page lands.
 */
export function PageSkeleton() {
  return (
    // Clipped to the reserved content height in AppLayout: an
    // unclipped six-card grid is far taller than short final pages,
    // and the footer jumping up when it lands is layout shift.
    <div
      aria-busy="true"
      aria-label="Loading page"
      className="max-h-[calc(100dvh-12.5625rem)] overflow-hidden sm:max-h-[calc(100dvh-13.0625rem)] md:max-h-[calc(100dvh-8.5625rem)]"
    >
      <Skeleton className="h-8 w-56 max-w-full" />
      <Skeleton className="mt-3 h-4 w-80 max-w-full" />
      <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <RecipeCardSkeleton key={i} />
        ))}
      </div>
    </div>
  );
}
