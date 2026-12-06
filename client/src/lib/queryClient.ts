import { QueryClient } from '@tanstack/react-query';

/**
 * The app-wide QueryClient singleton. main.tsx provides it to React;
 * non-React code that must drop account state (the api 401 interceptor,
 * the offline-flush invalidation) reaches the same instance here instead
 * of a second, invisible cache.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 60_000, retry: 1 },
  },
});
