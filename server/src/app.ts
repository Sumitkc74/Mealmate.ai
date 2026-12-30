import express, { type Express, type Request, type Response } from 'express';
import path from 'node:path';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import { env } from './config/env';
import { logger } from './config/logger';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { correlationId } from './middleware/correlationId';
import { csrfOriginCheck } from './middleware/csrfOrigin';
import { metricsHandler, metricsMiddleware } from './middleware/metrics';
import { installSwagger } from './utils/swagger';
import { getDeepHealth } from './services/healthCheck';
import { PersistentRateLimitStore } from './services/persistentRateLimitStore';
import authRoutes from './routes/authRoutes';
import recipeRoutes from './routes/recipeRoutes';
import mealPlanRoutes from './routes/mealPlanRoutes';
import groceryRoutes from './routes/groceryRoutes';
import nutritionRoutes from './routes/nutritionRoutes';
import aiRoutes from './routes/aiRoutes';
import adminRoutes from './routes/adminRoutes';
import noticeRoutes from './routes/noticeRoutes';
import guestGenDemoRoutes from './routes/guestGenDemoRoutes';

export function createApp(): Express {
  const app = express();

  // Trust first-hop reverse proxy (Kubernetes Ingress / Nginx) for accurate client IP resolution in rateLimit
  app.set('trust proxy', 1);

  // Security & infra middleware
  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(',').map((s) => s.trim()),
      credentials: true,
      exposedHeaders: ['X-Correlation-ID', 'X-Backup-Size-Bytes', 'X-Backup-Gzip-Size-Bytes', 'X-Backup-Restore-Limit-Bytes', 'X-Backup-Warning'],
    })
  );
  app.use(compression());
  // Parse cookies so the auth middleware can read the httpOnly JWT cookie.
  app.use(cookieParser());
  // CSRF: the production auth cookie is SameSite=None (cross-site
  // frontend), so mutating cookie-auth requests must prove they came
  // from a configured frontend origin. See middleware/csrfOrigin.
  app.use(csrfOriginCheck);
  // Scoped body parsing: 10mb for fridge photo vision analysis; 1mb
  // globally to prevent memory exhaustion DoS. The admin restore route
  // parses its own (50mb) body AFTER the rate limiter and admin auth
  // (see adminRoutes), so the global parsers skip that path entirely —
  // an unauthenticated caller never gets a large body parsed.
  app.use('/api/ai/pantry/vision', express.json({ limit: '10mb' }));
  const globalJson = express.json({ limit: '1mb' });
  const globalUrlencoded = express.urlencoded({ extended: true, limit: '1mb' });
  app.use((req, res, next) => {
    if (req.path === '/api/admin/restore') return next();
    return globalJson(req, res, next);
  });
  app.use((req, res, next) => {
    if (req.path === '/api/admin/restore') return next();
    return globalUrlencoded(req, res, next);
  });

  // Observability: correlation IDs first so logs + metrics can reference them.
  app.use(correlationId());
  // Always mounted: the admin metrics summary reads this registry,
  // including in tests. Raw /metrics exposition stays non-production.
  app.use(metricsMiddleware());

  // Serve cached recipe images and other static assets.
  app.use('/static', express.static(path.resolve(__dirname, '..', 'static')));

  // Logging (skip during tests)
  if (env.NODE_ENV !== 'test') {
    app.use(
      morgan(':method :url :status :response-time ms :res[x-correlation-id]', {
        stream: { write: (msg) => logger.info(msg.trim()) },
      })
    );
  }

  // Rate limiter on all /api routes
  app.use(
    '/api',
    rateLimit({
      windowMs: env.RATE_LIMIT_WINDOW_MS,
      max: env.RATE_LIMIT_MAX,
      standardHeaders: true,
      legacyHeaders: false,
      // Mongo-backed so restarts/instances share counts; memory
      // fallback only while Mongo is briefly unreachable.
      store: new PersistentRateLimitStore('global-api'),
      passOnStoreError: true,
      // Read-only browsing must not 429: behind the Vercel rewrite many
      // visitors can share a proxy IP, and one recipes page load makes
      // several GETs. Writes/AI/auth keep their own stricter limiters.
      skip: (req) => req.method === 'GET',
      message: {
        success: false,
        message: 'Too many requests right now. Please wait a moment and try again.',
      },
    })
  );

  // Deep health check: pings MongoDB and the AI service (cached briefly,
  // see services/healthCheck). Mongo unreachable -> 503 `down`; AI
  // unreachable -> 200 `degraded` with success: true, because the core
  // app works without AI and the free-tier AI service sleeps routinely
  // (the keep-alive hook requires success: true). In production the
  // version, env, and uptime stay hidden — operational details, not
  // public information — but status/checks are the point of the probe.
  app.get('/api/health', async (_req: Request, res: Response) => {
    const health = await getDeepHealth();
    const httpStatus = health.status === 'down' ? 503 : 200;
    if (env.NODE_ENV === 'production') {
      res.status(httpStatus).json({
        success: health.status !== 'down',
        status: health.status,
        checks: health.checks,
        // Recent-probe history for the public /status page, persisted
        // in MongoDB so it survives restarts; no operational secrets.
        history: health.history,
        uptime: health.uptime,
        incidents: health.incidents,
      });
      return;
    }
    res.status(httpStatus).json({
      success: health.status !== 'down',
      status: health.status,
      checks: health.checks,
      history: health.history,
      uptime: health.uptime,
      incidents: health.incidents,
      service: 'mealmate-server',
      version: '0.3.0',
      env: env.NODE_ENV,
      uptimeSeconds: process.uptime(),
      timestamp: new Date().toISOString(),
    });
  });

  // Prometheus metrics and the OpenAPI docs are operational surfaces, not
  // public API: they are only mounted outside production.
  if (env.NODE_ENV !== 'production') {
    app.get('/metrics', metricsHandler);
    installSwagger(app);
  }

  // Feature routes
  app.use('/api/auth', authRoutes);
  app.use('/api/recipes', recipeRoutes);
  app.use('/api/mealplans', mealPlanRoutes);
  app.use('/api/grocery', groceryRoutes);
  app.use('/api/nutrition', nutritionRoutes);
  app.use('/api/ai', aiRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/notices', noticeRoutes);
  // Public generative demo; OFF unless GUEST_GEN_DEMO_ENABLED=true.
  app.use('/api/guest-demo', guestGenDemoRoutes);

  // 404 + error handler (always last)
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
