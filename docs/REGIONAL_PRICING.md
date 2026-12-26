# Regional grocery reference prices

MealMate shows online reference prices on the grocery list (Prices
section) as suggestions next to the prices the user enters. Entered
prices are never overwritten; a suggestion is only applied when the
user taps "Use this price". When no online source can serve the
chosen currency, the UI says so in plain English and entered prices
keep working exactly as before. The sustainability panel's cost stays
the existing approximate estimate and points to the grocery list for
item-by-item sourced prices.

Research date: December 23, 2026.

## Chosen source: U.S. Bureau of Labor Statistics (USD)

- CPI Average Price Data: monthly average retail prices for selected
  foods, U.S. city average, in USD per lb / dozen / gallon.
  Item list: https://www.bls.gov/cpi/additional-resources/average-price-publication-list.htm
- Public Data API: https://www.bls.gov/developers/api_faqs.htm
  - Version 1 needs **no key or registration**: 25 queries/day,
    25 series/query, 10 years/query.
  - Version 2 uses a free registration key: 500 queries/day,
    50 series/query. MealMate reads it from the optional server
    environment variable `BLS_API_KEY` (never sent to the browser,
    never required). Without it, version 1 is used.
- Terms: BLS data is U.S. government data; the API terms ask users to
  cite the retrieval date and note that BLS cannot vouch for data
  after retrieval. The UI therefore always shows the source, the
  price month, and the retrieval date, and says stores may differ.
- Reliability: official statistics, monthly cadence, stable series
  ids (`APU0000` + item code). Weaknesses: only ~24 staple foods are
  wired up (the full published list is larger, but one no-key query
  caps at 25 series), some series have missing months, and a national
  average is not a local store price. Lines whose amount cannot be
  converted into the reference unit (e.g. cups of flour) show the
  per-unit price only — no line total is invented.

Implementation: `server/src/services/regionalPrices.ts` (provider
interface + BLS provider + 24-hour in-memory cache with stale-on-error
and a 5-minute failure cache, so the free quota is not burned),
`GET /api/grocery/reference-prices?currency=USD|NPR|EUR` (public,
read-only), and `client/src/lib/regionalPrices.ts` (ingredient
matching, unit conversion, source/date labeling).

## Fallback source: FRED (USD, same BLS series)

Added December 24, 2026, after the BLS API proved unreachable from
the production host (Render) while working from elsewhere — the
endpoint kept answering `available: false` despite the v2→v1 key
fallback. Provider order is now **BLS → FRED → plain fallback**, and
the result names whichever source actually answered.

- FRED (Federal Reserve Bank of St. Louis) mirrors the BLS average
  retail price series under the same `APU0000…` ids, downloadable
  without a key: `https://fred.stlouisfed.org/graph/fredgraph.csv?id=…`
  (wide CSV: `observation_date` plus one column per series, empty
  cells for missing months). Values match BLS (verified live:
  flour 2026-11 $0.525/lb from both).
- Quirks handled in code: one CSV request returns at most **12
  series** (more are silently dropped), so the 24-item catalog is
  fetched in two parallel chunks; a multi-series request ignores
  the `cosd` start-date parameter and returns full history (~40 KB
  per chunk, cached a day); requests carrying Node's default user
  agent hang until timeout, so an explicit MealMate user agent is
  sent (also added to BLS requests); peppers and broccoli stop at
  2020-03 on FRED, so any series whose latest value is over
  6 months old is dropped instead of shown as current — FRED
  currently serves 22 of the 24 catalog items.
- Source label when FRED answers: "FRED, Federal Reserve Bank of
  St. Louis (average retail prices from the U.S. Bureau of Labor
  Statistics, U.S. city average)", with the same price-month and
  retrieval-date labeling as BLS.

## Researched and not used

| Source | Coverage | Free / key | Why not used |
| --- | --- | --- | --- |
| Open Prices (Open Food Facts) — https://openfoodfacts.github.io/openfoodfacts-server/api/tutorials/product-prices/ , data under ODbL (https://huggingface.co/datasets/openfoodfacts/open-prices) | Worldwide in principle, crowdsourced by barcode + store | Free, no key for reads | Coverage is thin and heavily skewed to France; prices attach to barcoded products, not generic ingredients like "rice", so most grocery lines would not match. A possible future EU provider behind the same interface. |
| Eurostat HICP / Statistics API — https://ec.europa.eu/eurostat/web/user-guides/data-browser/api-data-access/api-introduction , reuse policy https://ec.europa.eu/eurostat/help/copyright-notice | EU member states | Free, no key, attribution required | Publishes price **indices** (change over time), not absolute prices per item, so it cannot price a grocery line without a base price from elsewhere. |
| WFP food prices on HDX — https://centre.humdata.org/wfp-showcases-hunger-data-on-hdx/ (CC BY-IGO) | ~76 low/middle-income countries incl. Nepal, market staple prices, monthly | Free dataset downloads | **Now used for NPR** (see below): bulk CSV per country, reduced server-side to a monthly median. |
| World Bank Real Time Food Prices (Nepal) — https://microdata.worldbank.org/catalog/8666 | Nepal, 42 markets, ~19 staple products, monthly estimates | Open data download | Model-estimated (partly machine-learned) staple prices as bulk downloads, not a query API; same future-import shape as WFP. |
| FAO FPMA / GIEWS — https://data.apps.fao.org/catalog/dataset/domestic-market-prices-fpma , https://www.fao.org/prices/en/ | ~90 countries, monthly retail/wholesale staple prices | Free tool/downloads | Download/tool oriented, staple commodities; no lightweight per-item API. |
| Numbeo Supermarket / Cost of Living API — https://www.numbeo.com/api/supermarket-prices-api , https://www.numbeo.com/api/cost-of-living-api | Worldwide cities/countries incl. Nepal and EU, generic groceries | **Paid** API plans, key required | Paid — excluded by the no-paid-APIs rule, despite good coverage. |
| Spoonacular Food API — https://spoonacular.com/food-api/pricing , https://spoonacular.com/food-api/faq | US-centric estimated ingredient costs | Free tier is tiny/point-based, key required, paid plans from $29/month | Key-required with a very limited free tier and estimated (not regional) costs; not a regional price source. |
| Grocery Charts API — https://grocerycharts.com/api/ | US averages (republished BLS/USDA) | Free, no key | A third-party republication of the same BLS data; using BLS directly is more reliable and traceable. |

## Adding a provider (NPR / EUR)

Implement `RegionalPriceProvider` in
`server/src/services/regionalPrices.ts` (one currency, dated
per-unit prices with a source name and URL, `null` when nothing
usable), register it in `registerDefaultRegionalPriceProviders`,
extend the client keyword matching if its item keys differ, and keep
the same rules: label source + price date + retrieval date in the
UI, never overwrite entered prices, never invent a price, and fall
back plainly when the source is down.

## Chosen source: WFP market prices for Nepal via HDX (NPR)

Added December 24, 2026.

- Dataset `wfp-food-prices-for-nepal` on HDX
  (https://data.humdata.org/dataset/wfp-food-prices-for-nepal),
  CC BY-IGO, no key. One bulk CSV (~6 MB, monthly retail prices at
  ~25 monitored markets, NPR per KG / L / Dozen / Unit; verified
  live Dec 24, 2026: latest month 2026-10, 24 commodities).
- The server downloads the file whole and shows the **median price
  across markets for each commodity's latest month** (eggs converted
  from per-unit to per-dozen). Commodities over 6 months old are
  dropped. 23 items are wired up (rice, wheat flour, lentils,
  chickpeas, black beans, chicken, fish, eggs, milk, mustard and
  soybean oil, potatoes, tomatoes, cabbage, carrots, pumpkin,
  mustard leaves, apples, bananas, oranges, peanuts, sugar, salt).
- Because the file changes monthly and is large, the NPR result is
  cached in memory for **30 days** (USD stays 24 hours), with the
  same stale-on-error and 5-minute failure cache. No snapshot is
  bundled: if HDX is unreachable on a cold start, the plain
  "not available right now" fallback shows and entered prices work.
- Source label: "World Food Programme (WFP) market prices for
  Nepal, via HDX (median across monitored markets)", with the same
  price-month and retrieval-date labeling as USD. Market medians are
  not Kathmandu retail prices; the UI says stores may differ.

## EUR reference pricing — researched again December 25, 2026, not integrated

Conflict noted: the owner previously said to ignore EUR; a later
improvement list asked for European reference pricing if there is a
European audience. Research was done, but nothing was integrated,
for both reasons below. EUR keeps the plain fallback ("Online
reference prices are not available right now. You can still enter
your own prices."), and entered EUR prices plus currency conversion
(below) keep working.

No genuinely free, no-key, reliable per-item retail source exists
for Europe as a whole:

- Open Prices (Open Food Facts) is free/no-key for reads, but
  crowdsourced by barcode + shop, thin, and heavily skewed to
  France; generic ingredients like "rice" mostly do not match.
- Eurostat HICP publishes price indices, not absolute per-item
  prices, so it cannot price a grocery line.
- EC DG AGRI / ECB farm-gate and wholesale prices are not retail
  shelf prices; showing them as grocery prices would mislead.
- Turnkey retailer price files exist only per country (e.g.
  Croatia's mandated daily files, Norway's Kassalapp) — one small
  market each, not a European source, and Norway is not EUR.
- Pan-European aggregators (Numbeo, Pepesto, Spoonacular) are
  paid and/or key-required — excluded by the no-paid-APIs rule.

Revisit only if the owner confirms a European audience and picks a
country (then a per-country source behind the same provider
interface) or accepts Open Prices' sparse coverage with clear
labelling.

## Currency conversion rates (live, free, no key)

Added December 25, 2026. Conversion between USD/NPR/EUR (grocery
totals, sustainability cost) now uses Frankfurter
(https://frankfurter.dev): free, no key, no signup, daily reference
rates blended from central banks and other official sources
including the ECB. These are daily reference rates, not live
market quotes.

- Server: `GET /api/grocery/exchange-rates`
  (`server/src/services/exchangeRates.ts`) — 12-hour cache,
  stale-on-error with a 5-minute failure cache, sanity bounds on
  EUR/NPR, and a cold-start fallback to MealMate's built-in static
  approximate rates (1 USD ≈ 133 NPR ≈ 0.92 EUR, from 24 Dec 2026),
  labelled as built-in, never as live.
- Client: `client/src/lib/exchangeRates.ts` (12-hour browser cache
  for live rates only) + `useExchangeRates`; totals and the
  sustainability panel convert at the same rates they label.
- Every converted amount names its rate, source, and rate date,
  e.g. "Converted at 1 USD ≈ 0.8611 EUR — Frankfurter (daily
  reference rates from central banks, including the European
  Central Bank), rate date 24 Dec 2026." The static fallback keeps
  the "built-in approximate rate … not a live exchange rate"
  wording.
- Tests: `server/src/__tests__/exchangeRates.test.ts`,
  `client/src/__tests__/exchangeRates.test.ts`.
