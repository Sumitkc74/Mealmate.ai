import { useEffect, useState } from 'react';
import {
  fetchExchangeRates,
  staticExchangeRates,
  type ExchangeRates,
} from '@/lib/exchangeRates';

/**
 * Conversion rates for display: starts with the built-in static
 * rates (labelled as such) and swaps in live Frankfurter rates when
 * they load. Never blocks rendering and never throws.
 */
export function useExchangeRates(): ExchangeRates {
  const [rates, setRates] = useState<ExchangeRates>(staticExchangeRates);
  useEffect(() => {
    let cancelled = false;
    void fetchExchangeRates().then((result) => {
      if (!cancelled) setRates(result);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return rates;
}
