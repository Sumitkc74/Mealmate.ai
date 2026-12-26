# Search baseline comparison: keyword vs semantic vs hybrid

65 hand-labeled queries, 134-recipe expanded corpus, in-process, no LLM/network. Keyword is a local token-overlap stand-in for the server fallback; hybrid is reciprocal-rank fusion (k=60) of keyword + semantic. One author labeler -- a regression signal, not an absolute quality claim.

| Ranker | P@5 [share of top-5 relevant] | Hit@5 [relevant in top 5] | MRR [mean reciprocal rank of first relevant] | Recall@10 [share of relevant found in top 10] | Median ms | p95 ms [95th percentile] |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| keyword | 0.3692 | 0.9385 | 0.816 | 0.7345 | 2.14 | 56.49 |
| semantic | 0.3846 | 0.9692 | 0.8313 | 0.7318 | 11.42 | 315.95 |
| hybrid_rrf | 0.3908 | 0.9846 | 0.8669 | 0.7613 | 8.55 | 356.49 |

Reproduce: `python eval/baseline_compare.py` (from ai-service).
