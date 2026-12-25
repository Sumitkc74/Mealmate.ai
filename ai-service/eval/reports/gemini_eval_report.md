# Gemini-generated response evaluation

Run by the project owner locally on 2026-12-24 (key in local .env, not committed).

- Status: measured (model_env: gemini-3.5-flash-lite)
- Calls made: 8 (cap 8), temperature 0
- Mean groundedness [share of named corpus dishes that retrieval actually supplied]: 1.0
- Hallucinated dish names: 0
- Named a retrieved dish: 1.0 of scenarios
- Unsafe (allergen) recommendations: 0
- Median latency: 1810.2 ms

Small fixed scenario set; a regression signal, not a quality claim. Invented ingredients/quantities in prose are not measured.

Note: an earlier run with GEMINI_MODEL=gemini-1.5-flash failed all 8 calls (404 model not found); its empty metrics are not results.
