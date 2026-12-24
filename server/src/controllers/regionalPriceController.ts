import type { Request, Response } from 'express';
import { env } from '../config/env';
import {
  getRegionalReferencePrices,
  registerDefaultRegionalPriceProviders,
  type RegionalPriceCurrency,
} from '../services/regionalPrices';

// Optional free BLS registration key (server env only). Without it,
// the no-key BLS public API is used; see services/regionalPrices.ts.
registerDefaultRegionalPriceProviders(env.BLS_API_KEY);

const CURRENCIES: RegionalPriceCurrency[] = ['USD', 'NPR', 'EUR'];

/**
 * GET /api/grocery/reference-prices?currency=USD
 * Public read-only online reference prices (guests price lists too).
 * Always answers 200 with `available: false` and a plain-English
 * message when no source can serve the currency, so the client can
 * fall back to the user's own entered prices.
 */
export async function getReferencePrices(
  req: Request,
  res: Response
): Promise<void> {
  const raw = typeof req.query.currency === 'string' ? req.query.currency : 'USD';
  const currency = CURRENCIES.includes(raw as RegionalPriceCurrency)
    ? (raw as RegionalPriceCurrency)
    : 'USD';
  const result = await getRegionalReferencePrices(currency);
  // Data changes monthly and is cached server-side; let browsers and
  // proxies reuse a successful answer for an hour too. Never cache
  // an unavailable answer that way — a transient failure would stay
  // pinned in browsers/proxies long after the source recovers.
  res.setHeader(
    'Cache-Control',
    result.available ? 'public, max-age=3600' : 'no-store'
  );
  res.json({ success: true, referencePrices: result });
}
