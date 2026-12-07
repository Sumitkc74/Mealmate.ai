import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Top-level React error boundary. Catches render-time exceptions in any child
 * component and surfaces a recovery UI instead of leaving the app blank.
 *
 * Async errors (fetch failures etc.) are handled per-component via TanStack
 * Query's `isError` state - this boundary is for genuine render crashes.
 */
const CHUNK_RELOAD_KEY = 'mealmate-chunk-reload';
/** Auto-reload at most once per cooldown, not once per session: a
 * later deploy in the same session may stale the chunks again. */
const CHUNK_RELOAD_COOLDOWN_MS = 60_000;

function chunkReloadDue(): boolean {
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) ?? 0);
    return !last || Date.now() - last > CHUNK_RELOAD_COOLDOWN_MS;
  } catch {
    return true;
  }
}

/**
 * A lazy route chunk that no longer exists on the server — happens after a
 * deploy, when the service worker (or a cached shell) still references the
 * previous build's chunk hashes. The fix is to load the new build, not to
 * show an error screen.
 */
function isChunkLoadError(error: Error): boolean {
  return (
    error.name === 'ChunkLoadError' ||
    /Failed to fetch dynamically imported module/i.test(error.message) ||
    /Loading chunk [\w-]+ failed/i.test(error.message)
  );
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    // For a stale-chunk failure we reload (once) instead of showing the
    // error screen — unless we already reloaded and it still fails, in
    // which case the error UI is the honest outcome.
    if (isChunkLoadError(error) && chunkReloadDue()) {
      return { error: null };
    }
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Surface to the console for dev; in production this is where a Sentry
    // (or similar) hook would go.
    console.error('Unhandled render error:', error, info.componentStack);
    if (isChunkLoadError(error) && chunkReloadDue()) {
      try {
        sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
      } catch {
        // Storage unavailable: reload anyway.
      }
      window.location.reload();
    }
  }

  private handleReset = (): void => {
    // Manual retry re-arms the chunk auto-reload.
    try {
      sessionStorage.removeItem(CHUNK_RELOAD_KEY);
    } catch {
      // ignore
    }
    this.setState({ error: null });
  };

  private handleReload = (): void => {
    try {
      sessionStorage.removeItem(CHUNK_RELOAD_KEY);
    } catch {
      // ignore
    }
    window.location.reload();
  };

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div
          role="alert"
          className="mx-auto mt-16 max-w-lg space-y-4 rounded-lg border border-red-200 bg-red-50 p-6 text-center"
        >
          <h1 className="text-2xl font-bold text-red-800">Something went wrong</h1>
          <p className="text-sm text-red-700">
            MealMate hit an unexpected error. You can try again, or reload the page.
          </p>
          <pre className="overflow-auto rounded bg-white/70 p-2 text-left text-xs text-red-900">
            {this.state.error.message}
          </pre>
          <div className="flex justify-center gap-2">
            <Button variant="secondary" onClick={this.handleReset}>
              Try again
            </Button>
            <Button onClick={this.handleReload}>Reload</Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
