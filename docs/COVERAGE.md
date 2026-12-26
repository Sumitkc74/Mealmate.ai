# MealMate test coverage

Measured Dec 25, 2026, local working tree (which includes other
in-progress changes; numbers will shift as those land).

## AI service (measured)

Command: `python -m pytest tests --cov=app --cov-branch`
**465 passed.** Combined line+branch coverage **73%** [share of
statements and branch paths exercised by tests].

Weakest modules, honestly: `azure_search.py` 26% [optional provider
path], `dietary.py` 36%, `vision.py` 38% [pantry photo, needs a
live key for full paths], `gemini.py` 47% and `llm_provider.py` 51%
[LLM call paths not exercised without a key/quota],
`recommender.py` 54%, `recipe_gen.py` 59%. Strong: schemas,
security, collab, embeddings, pantry parser at 100%; metrics 94%
(includes the new token counter).

New tests added with this measurement:
`tests/test_eval_expanded.py` (expanded eval scorer, adversarial
cases) and `tests/test_graceful_degradation.py` (unloaded service,
empty/nonsense queries, unknown seed, instrumentation safety) —
15 tests, all passing, no LLM/network.

## Server / client (not re-measured Dec 25, 2026)

A full server Jest coverage run was started and stopped after
~8 minutes on the shared development VM without finishing, while
other changes were landing in the same tree; no current server or
client percentage is claimed here. Re-run on a quiet tree:
`cd server && npm run test:coverage`,
`cd client && npm run test:coverage`. Earlier line-coverage figures
from Dec 23, 2026 predate several batches and should not be quoted
as current.
