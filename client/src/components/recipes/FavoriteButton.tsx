import { useState } from 'react';
import { useFavorites } from '@/hooks/useFavorites';
import { cn } from '@/lib/cn';

interface FavoriteButtonProps {
  recipeId: string;
  recipeTitle: string;
  className?: string;
}

/** Heart toggle that saves / unsaves a recipe as a favorite. */
export function FavoriteButton({
  recipeId,
  recipeTitle,
  className,
}: FavoriteButtonProps) {
  const { isFavorite, toggleFavorite } = useFavorites();
  const [pending, setPending] = useState(false);
  const saved = isFavorite(recipeId);

  async function handleClick(event: React.MouseEvent) {
    // Cards are links: saving must not navigate.
    event.preventDefault();
    event.stopPropagation();
    if (pending) return;
    setPending(true);
    try {
      await toggleFavorite(recipeId);
    } catch {
      // Best-effort: the heart simply stays as it was.
    } finally {
      setPending(false);
    }
  }

  return (
    <button
      type="button"
      aria-pressed={saved}
      aria-label={
        saved
          ? `Remove ${recipeTitle} from favorites`
          : `Save ${recipeTitle} to favorites`
      }
      title={saved ? 'Remove from favorites' : 'Save to favorites'}
      disabled={pending}
      onClick={(event) => void handleClick(event)}
      className={cn(
        'flex h-9 w-9 items-center justify-center rounded-full border transition-colors',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2',
        saved
          ? 'border-brand-300 bg-brand-50 text-brand-700'
          : 'border-line bg-card/95 text-ink-mute hover:border-brand-300 hover:text-brand-700',
        className
      )}
    >
      <svg
        viewBox="0 0 24 24"
        className="h-4.5 w-4.5"
        width="18"
        height="18"
        fill={saved ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
      </svg>
    </button>
  );
}
