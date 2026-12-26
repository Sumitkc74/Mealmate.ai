import type { Request, Response } from 'express';
import { getExchangeRates } from '../services/exchangeRates';

/**
 * GET /api/grocery/exchange-rates
 * Public read-only USD->EUR/NPR conversion rates (guests convert
 * totals too). Always 200: live Frankfurter rates when available,
 * otherwise the labelled built-in static rates, so the client can
 * always convert and always say which source/date it used.
 */
export async function getExchangeRatesHandler(
  _req: Request,
  res: Response
): Promise<void> {
  const result = await getExchangeRates();
  res.setHeader(
    'Cache-Control',
    result.live && !result.stale ? 'public, max-age=3600' : 'no-store'
  );
  res.json({ success: true, exchangeRates: result });
}
