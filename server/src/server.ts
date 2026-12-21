import {
  syncRecipesToRag,
  retryFailedRagSync,
  RAG_SYNC_RETRY_INTERVAL_MS,
} from './services/ragSync';
import { reverifyPendingRecipes } from './controllers/recipeController';
import { processPendingDeletions } from './services/accountDeletion';
import { processDueRecipeDeletions } from './services/recipeLifecycle';
import { createApp } from './app';
import { connectDB, disconnectDB } from './config/db';
import { env } from './config/env';
import { logger } from './config/logger';
import { initRealtime } from './services/realtime';
import { repairLegacyRecipeImages, normalizePollinationsImageUrls } from './services/imageRepair';
import { runLinkCheck, LINK_CHECK_INTERVAL_MS } from './services/linkCheck';
import {
  consolidateDuplicateGroceryLists,
  createGroceryListIndexes,
} from './services/groceryGeneration';
import { createRecipeIndexes, prepareRecipeIndexes } from './services/recipeDuplicates';

async function bootstrap() {
  await connectDB();

  // Consolidate pre-index duplicates before listen so no request can
  // race index creation; a failure here is fatal — serving without the
  // uniqueness guarantees would re-open the duplicate races. Grocery
  // consolidation and recipe preparation stay sequential because recipe
  // folding repoints grocery-list sources. Once both data sets are
  // safe, their independent index builds can run in parallel.
  await consolidateDuplicateGroceryLists();
  await prepareRecipeIndexes();
  await Promise.all([createGroceryListIndexes(), createRecipeIndexes()]);

  // Repair recipes whose image points at a file on the server disk that a
  // deploy wiped: the disk is only a cache, so a missing file means the
  // stored URL dangles. Rewrites to a remote Pollinations URL in MongoDB
  // (the persistent store). Never crashes boot; a no-op when nothing is
  // legacy or every cached file is still on disk.
  await repairLegacyRecipeImages()
    .then((result) => logger.info(result, 'Legacy recipe image repair done'))
    .catch((err) => logger.error({ err }, 'Legacy recipe image repair failed'));

  const app = createApp();

  const server = app.listen(env.PORT, () => {
    logger.info(`🚀 MealMate server listening on http://localhost:${env.PORT} [${env.NODE_ENV}]`);
  });

  // Strip query strings off stored Pollinations image URLs (the bare
  // prompt URL is the form proven to load). Runs after the server starts
  // listening so its network checks never block startup; never crashes
  // boot, and a no-op when every stored URL is already bare.
  void normalizePollinationsImageUrls()
    .then((result) => logger.info(result, 'Pollinations image URL normalization done'))
    .catch((err) => logger.error({ err }, 'Pollinations image URL normalization failed'));

  // Internal broken links/images check: every recipe image, site page,
  // and attributions link, after startup and then daily, but only when
  // the previous report is at least a day old. Runs after listen so it
  // never blocks startup; the run itself never throws (failures are
  // broken items / a logged error), and it only fires while the server
  // is awake — the free tier sleeps overnight, which is accepted.
  void runLinkCheck({ force: false })
    .then((result) => logger.info(result, 'Link check done'))
    .catch((err) => logger.error({ err }, 'Link check failed'));

  initRealtime(server);

  // Sync MongoDB recipes into RAG index after startup
  // Small delay to ensure AI service is ready
  setTimeout(() => void syncRecipesToRag(), 8000);

  // Re-verify recipes published while the AI check was unavailable. Runs
  // every 10 minutes; a no-op when nothing is pending, and a no-op while the
  // AI service is still down (recipes stay pending). Unref'd so it never
  // keeps the process alive, and skipped in tests.
  if (env.NODE_ENV !== 'test') {
    setInterval(
      () =>
        void reverifyPendingRecipes().catch((err) =>
          logger.error({ err }, 'Pending recipe re-verification failed')
        ),
      10 * 60 * 1000
    ).unref();
    // Delete accounts whose scheduled-deletion date has passed: once at
    // startup (a restart must not leave due deletions waiting for the
    // first interval), then every 10 minutes. Unref'd, skipped in tests.
    void processPendingDeletions().catch((err) =>
      logger.error({ err }, 'Startup account deletion sweep failed')
    );
    void processDueRecipeDeletions().catch((err) =>
      logger.error({ err }, 'Startup recipe deletion sweep failed')
    );
    setInterval(
      () =>
        void Promise.all([
          processPendingDeletions(),
          processDueRecipeDeletions(),
        ]).catch((err) => logger.error({ err }, 'Pending deletion sweep failed')),
      10 * 60 * 1000
    ).unref();
    // Retry a failed RAG sync every 10 minutes until it catches up:
    // the sync's own retry loop is finite, so a longer AI-service
    // outage would otherwise leave deleted recipes indexed until the
    // next mutation or restart. No-op while the last recorded sync
    // outcome is not 'failed'. Unref'd, skipped in tests.
    setInterval(
      () =>
        void retryFailedRagSync().catch((err) =>
          logger.error({ err }, 'Failed RAG sync retry check failed')
        ),
      RAG_SYNC_RETRY_INTERVAL_MS
    ).unref();
    // Daily link check (see above). Same pattern: unref'd, skipped in
    // tests, due-gated, and the run itself never throws.
    setInterval(
      () =>
        void runLinkCheck({ force: false }).catch((err) =>
          logger.error({ err }, 'Scheduled link check failed')
        ),
      LINK_CHECK_INTERVAL_MS
    ).unref();
  }

  const shutdown = async (signal: string) => {
    logger.info(`Received ${signal} — shutting down gracefully`);
    server.close(async () => {
      await disconnectDB();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.error({ reason }, 'Unhandled promise rejection');
  });
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'Uncaught exception');
    process.exit(1);
  });
}

bootstrap().catch((err) => {
  logger.fatal({ err }, 'Failed to start server');
  process.exit(1);
});
// Reloaded with AI service on port 8001

