import { Recipe } from '../models/Recipe';
import {
  LinkCheckReport,
  LINK_CHECK_REPORT_KEY,
  type ILinkCheckItem,
  type LinkCheckItemKind,
} from '../models/LinkCheckReport';
import { stripPollinationsQuery } from './imageRepair';
import { deriveImageSource } from '../utils/imageSource';
import { frontendBaseUrl, isMailConfigured, ownerInbox, sendLinkCheckAlert } from './mailer';
import { logger } from '../config/logger';
import { fetchStatusSafely } from '../utils/ssrfGuard';

/**
 * The internal broken links/images check. It lives in the server
 * process — no agent, no external cron — and runs after startup and
 * on the daily interval only when the previous check is due; an admin
 * can force a run at any time (see server.ts). It reads recipe images
 * straight from MongoDB, checks each URL with GET, retries a failure
 * once, and stores the run in the LinkCheckReport singleton for the
 * admin link-health page. Newly broken items are emailed once to the
 * owner inbox; items that stay broken do not re-email.
 *
 * A broken Pollinations image is self-healing, the same rule as the
 * boot normalize pass: the bare prompt URL (query string stripped) is
 * tried, and when it loads the recipe is rewritten to it. Any other
 * broken URL is only reported, never rewritten.
 *
 * GET, not HEAD: Pollinations answers HEAD 200 even for images whose
 * GET 402s (HEAD never triggers generation), so only GET proves an
 * image loads. The body is cancelled once the status is known, so no
 * image bytes are downloaded.
 *
 * The whole run is wrapped so it can never crash the server: a fetch
 * failure is a broken item, a mail failure is logged, and anything
 * unexpected is caught, logged, and reported as a zero result.
 */

const CHECK_TIMEOUT_MS = 15_000;
const RETRY_DELAY_MS = 60_000;
const POLLINATIONS_HOST = 'image.pollinations.ai';
const DAY_MS = 24 * 60 * 60 * 1000;

/** The live site pages the check hits (paths on the frontend). */
const SITE_PAGES: { path: string; label: string }[] = [
  { path: '/', label: 'Home page' },
  { path: '/recipes', label: 'Recipes page' },
  { path: '/privacy', label: 'Privacy policy page' },
  { path: '/terms', label: 'Terms page' },
  { path: '/attributions', label: 'Attributions page' },
];

/**
 * The external links from the attributions page. Mirrors
 * client/src/pages/AttributionsPage.tsx (the dependency table plus the
 * licence / imagery links) — update this list when that page gains or
 * loses a link. Deduplicated: the SIL Open Font License link appears
 * three times on the page.
 */
const ATTRIBUTION_LINKS: { url: string; label: string }[] = [
  { url: 'https://react.dev', label: 'React & React DOM' },
  { url: 'https://reactrouter.com', label: 'React Router' },
  { url: 'https://fastapi.tiangolo.com', label: 'FastAPI' },
  { url: 'https://scikit-learn.org', label: 'Scikit-learn' },
  { url: 'https://tailwindcss.com', label: 'Tailwind CSS' },
  { url: 'https://expressjs.com', label: 'Express' },
  { url: 'https://mongoosejs.com', label: 'Mongoose' },
  { url: 'https://github.com/pmndrs/zustand', label: 'Zustand' },
  { url: 'https://tanstack.com/query', label: 'TanStack Query' },
  { url: 'https://axios-http.com', label: 'Axios' },
  { url: 'https://socket.io', label: 'Socket.IO' },
  { url: 'https://ai.google.dev', label: 'Google Generative AI SDK' },
  { url: 'https://recharts.org', label: 'Recharts' },
  { url: 'https://github.com/parallax/jsPDF', label: 'jsPDF' },
  { url: 'https://sheetjs.com', label: 'SheetJS (xlsx)' },
  { url: 'https://react-dnd.github.io/react-dnd', label: 'React DnD' },
  { url: 'https://www.framer.com/motion', label: 'Framer Motion' },
  { url: 'https://github.com/remarkjs/react-markdown', label: 'React Markdown' },
  { url: 'https://github.com/dcodeIO/bcrypt.js', label: 'bcryptjs' },
  { url: 'https://github.com/auth0/node-jsonwebtoken', label: 'JSON Web Token' },
  { url: 'https://zod.dev', label: 'Zod' },
  { url: 'https://helmetjs.github.io', label: 'Helmet' },
  { url: 'https://getpino.io', label: 'Pino & Morgan' },
  { url: 'https://prometheus.io', label: 'Prometheus Client' },
  { url: 'https://vite.dev', label: 'Vite' },
  { url: 'https://scripts.sil.org/OFL', label: 'SIL Open Font License 1.1' },
  {
    url: 'https://creativecommons.org/licenses/by-sa/4.0/',
    label: 'Creative Commons BY-SA 4.0',
  },
  { url: 'https://commons.wikimedia.org', label: 'Wikimedia Commons' },
  { url: 'https://pollinations.ai', label: 'Pollinations.AI' },
  { url: 'https://opensource.org/licenses/MIT', label: 'MIT license' },
  { url: 'https://opensource.org/licenses/BSD-3-Clause', label: 'BSD 3-Clause license' },
  { url: 'https://www.apache.org/licenses/LICENSE-2.0', label: 'Apache 2.0 license' },
];

export interface LinkCheckResult {
  checked: number;
  broken: number;
  fixed: number;
  newlyBroken: number;
  emailed: boolean;
  /** True when this trigger bailed because a run was in progress or not due. */
  skipped: boolean;
}

export interface LinkCheckOptions {
  /** Delay before the single retry of failed URLs (60s in production). */
  retryDelayMs?: number;
  /**
   * Run even when the previous report is less than a day old. Defaults
   * to true so direct/manual calls preserve their existing behavior;
   * startup and scheduled triggers pass false.
   */
  force?: boolean;
}

interface CheckTarget {
  kind: LinkCheckItemKind;
  label: string;
  url: string;
  /** Recipe id, for the self-heal rewrite (recipe images only). */
  recipeId?: string;
}

const EMPTY_RESULT: LinkCheckResult = {
  checked: 0,
  broken: 0,
  fixed: 0,
  newlyBroken: 0,
  emailed: false,
  skipped: false,
};

/** True while a run is in progress — a second trigger bails out. */
let running = false;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One GET with a 15s timeout; the body is cancelled once the status is
 * known. Goes through the SSRF guard: recipe image URLs are
 * user-supplied and external links can redirect anywhere, so private /
 * metadata addresses are blocked and every redirect hop is
 * revalidated. Site pages are the operator-configured frontend (which
 * is localhost in dev), so only they may start private — a redirect
 * off that origin still gets the full check.
 */
async function fetchStatus(
  url: string,
  kind?: LinkCheckItemKind
): Promise<{ ok: boolean; status: number | 'error' }> {
  return fetchStatusSafely(url, CHECK_TIMEOUT_MS, {
    allowPrivateInitial: kind === 'site-page',
  });
}

function isPollinationsUrl(url: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase() === POLLINATIONS_HOST;
  } catch {
    return false;
  }
}

/**
 * Check every recipe image, site page, and attributions link; heal a
 * broken Pollinations image to its bare form when that loads; store the
 * run; email the owner once about newly broken items. Never throws.
 */
export async function runLinkCheck(options: LinkCheckOptions = {}): Promise<LinkCheckResult> {
  if (running) {
    logger.info('Link check already running, skipping duplicate trigger');
    return { ...EMPTY_RESULT, skipped: true };
  }
  running = true;
  const retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS;
  const force = options.force ?? true;
  try {
    const previous = await LinkCheckReport.findOne({ key: LINK_CHECK_REPORT_KEY }).lean();
    const lastCheckedAt = previous?.lastCheckedAt;
    if (
      !force &&
      lastCheckedAt &&
      Date.now() - lastCheckedAt.getTime() < LINK_CHECK_INTERVAL_MS
    ) {
      logger.info({ lastCheckedAt }, 'Link check not due yet, skipping');
      return { ...EMPTY_RESULT, skipped: true };
    }
    logger.info('Link check started');
    const previousBroken = new Set(previous?.previousBrokenUrls ?? []);

    const recipes = await Recipe.find({}).select('_id title imageUrl').lean();
    const base = frontendBaseUrl().replace(/\/$/, '');
    const targets: CheckTarget[] = [
      ...recipes
        .filter((r) => r.imageUrl)
        .map((r) => ({
          kind: 'recipe-image' as const,
          label: r.title,
          url: r.imageUrl as string,
          recipeId: String(r._id),
        })),
      ...SITE_PAGES.map((p) => ({
        kind: 'site-page' as const,
        label: p.label,
        url: `${base}${p.path}`,
      })),
      ...ATTRIBUTION_LINKS.map((l) => ({
        kind: 'external-link' as const,
        label: l.label,
        url: l.url,
      })),
    ];

    // First pass, all in parallel.
    const first = await Promise.all(targets.map((t) => fetchStatus(t.url, t.kind)));
    // One retry for the failures, also in parallel — a flaky moment
    // (Pollinations 402s come and go) must not condemn a working image.
    const failedIndexes = first.map((r, i) => (r.ok ? -1 : i)).filter((i) => i >= 0);
    const final = [...first];
    if (failedIndexes.length > 0) {
      await sleep(retryDelayMs);
      const retried = await Promise.all(
        failedIndexes.map((i) => {
          const target = targets[i];
          return target
            ? fetchStatus(target.url, target.kind)
            : Promise.resolve({ ok: false, status: 'error' as const });
        })
      );
      retried.forEach((r, j) => {
        const index = failedIndexes[j];
        if (index !== undefined) final[index] = r;
      });
    }

    // Self-heal: a broken Pollinations image is rewritten to its bare
    // form when that loads; anything else is only reported.
    const items: ILinkCheckItem[] = [];
    let fixed = 0;
    await Promise.all(
      targets.map(async (target, i) => {
        const result = final[i];
        if (!result) return;
        let itemFixed = false;
        if (
          !result.ok &&
          target.kind === 'recipe-image' &&
          target.recipeId &&
          isPollinationsUrl(target.url)
        ) {
          const bare = stripPollinationsQuery(target.url);
          if (bare !== target.url && (await fetchStatus(bare, target.kind)).ok) {
            // Conditional on imageUrl unchanged since read + __v bump,
            // so a concurrent edit / pending suggestion staleness wins.
            const healed = await Recipe.updateOne(
              { _id: target.recipeId, imageUrl: target.url },
              {
                $set: { imageUrl: bare, imageSource: deriveImageSource(bare) },
                $inc: { __v: 1 },
              }
            );
            if (healed.modifiedCount > 0) {
              logger.info(
                { id: target.recipeId, title: target.label, before: target.url, after: bare },
                'linkCheck: healed broken Pollinations image URL to bare form'
              );
              itemFixed = true;
              fixed += 1;
            }
          }
        }
        items.push({
          kind: target.kind,
          label: target.label,
          url: target.url,
          status: result.status,
          ok: result.ok,
          ...(itemFixed ? { fixed: true } : {}),
        });
      })
    );

    const brokenItems = items.filter((item) => !item.ok && !item.fixed);
    const newlyBroken = brokenItems.filter((item) => !previousBroken.has(item.url));
    const previousBrokenUrls = brokenItems.map((item) => item.url);

    try {
      await LinkCheckReport.findOneAndUpdate(
        { key: LINK_CHECK_REPORT_KEY },
        { $set: { lastCheckedAt: new Date(), items, previousBrokenUrls } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
    } catch (err) {
      if ((err as { code?: unknown })?.code !== 11000) throw err;
      await LinkCheckReport.updateOne(
        { key: LINK_CHECK_REPORT_KEY },
        { $set: { lastCheckedAt: new Date(), items, previousBrokenUrls } }
      );
    }

    let emailed = false;
    if (newlyBroken.length > 0 && isMailConfigured() && ownerInbox()) {
      try {
        await sendLinkCheckAlert(ownerInbox(), newlyBroken);
        emailed = true;
      } catch (err) {
        // Best-effort only: a failed alert must never fail the run.
        logger.error({ err }, 'Link check alert email failed');
      }
    }

    const result: LinkCheckResult = {
      checked: items.length,
      broken: brokenItems.length,
      fixed,
      newlyBroken: newlyBroken.length,
      emailed,
      skipped: false,
    };
    logger.info(result, 'Link check done');
    return result;
  } catch (err) {
    logger.error({ err }, 'Link check failed');
    return { ...EMPTY_RESULT };
  } finally {
    running = false;
  }
}

/** The stored report for the admin page, or nulls when never checked. */
export async function getLinkCheckReport(): Promise<{
  lastCheckedAt: Date | null;
  items: ILinkCheckItem[];
}> {
  const doc = await LinkCheckReport.findOne({ key: LINK_CHECK_REPORT_KEY }).lean();
  if (!doc) return { lastCheckedAt: null, items: [] };
  return { lastCheckedAt: doc.lastCheckedAt, items: doc.items ?? [] };
}

/** One day, for the daily interval in server.ts. */
export const LINK_CHECK_INTERVAL_MS = DAY_MS;
