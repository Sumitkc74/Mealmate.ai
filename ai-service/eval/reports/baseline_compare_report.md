# Search baseline comparison: keyword vs TF-IDF vs semantic vs hybrid

75 hand-labeled queries, 134-recipe expanded corpus, in-process, no LLM/network. Keyword is a local token-overlap stand-in for the server fallback; TF-IDF is pure lexical cosine over the indexed recipe documents (no expansion, LSA or boosts); hybrid is reciprocal-rank fusion (k=60) of keyword + semantic. One author labeler -- a regression signal, not an absolute quality claim.

Intervals are bootstrap 95% CIs [range the mean plausibly sits in, from resampling the 75 queries with replacement 10,000 times, seeded].

| Ranker | P@5 [share of top-5 relevant] | Hit@5 [relevant in top 5] | MRR [mean reciprocal rank of first relevant] | Recall@10 [share of relevant found in top 10] | Median ms | p95 ms [95th percentile] |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| keyword | 0.36 [0.3173, 0.4053] | 0.9333 [0.88, 0.9867] | 0.8117 [0.7383, 0.8811] | 0.7321 [0.6681, 0.7946] | 2.06 | 2.7 |
| tfidf | 0.3493 [0.3093, 0.392] | 0.9467 [0.8933, 0.9867] | 0.7876 [0.7149, 0.8567] | 0.7019 [0.6334, 0.7684] | 1.21 | 2.5 |
| semantic | 0.3787 [0.3307, 0.4293] | 0.9467 [0.8933, 0.9867] | 0.8446 [0.7746, 0.9081] | 0.7285 [0.6661, 0.7901] | 14.77 | 294.98 |
| hybrid_rrf | 0.4 [0.3573, 0.4427] | 0.9867 [0.96, 1.0] | 0.9036 [0.8491, 0.9522] | 0.7653 [0.7045, 0.8242] | 13.23 | 269.3 |

## Paired comparisons (same queries, A minus B)

Mean difference with bootstrap 95% CI [interval for the true mean difference], paired sign-flip permutation p [share of random sign flips at least as extreme; small = unlikely to be sampling noise], and win/tie/loss query counts. A CI covering 0 means the sample cannot distinguish the rankers on that metric -- not that they are equal. 16 comparisons are shown without multiple-comparison correction, so a lone p just under 0.05 should be read cautiously.

| Comparison | Metric | Mean diff | 95% CI | Permutation p | W/T/L | Significant at 0.05 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| semantic_minus_keyword | p_at_5 | 0.0187 | [-0.0267, 0.0667] | 0.4473 | 17/44/14 | no |
| semantic_minus_keyword | hit_at_5 | 0.0133 | [-0.0533, 0.08] | 1.0 | 4/68/3 | no |
| semantic_minus_keyword | mrr | 0.0329 | [-0.0377, 0.1047] | 0.3679 | 15/47/13 | no |
| semantic_minus_keyword | recall_at_10 | -0.0037 | [-0.0577, 0.0528] | 0.8964 | 12/46/17 | no |
| semantic_minus_tfidf | p_at_5 | 0.0293 | [-0.0107, 0.0693] | 0.186 | 16/48/11 | no |
| semantic_minus_tfidf | hit_at_5 | 0.0 | [-0.0667, 0.0667] | 1.0 | 3/69/3 | no |
| semantic_minus_tfidf | mrr | 0.0571 | [-0.0002, 0.1179] | 0.0664 | 14/55/6 | no |
| semantic_minus_tfidf | recall_at_10 | 0.0266 | [-0.0202, 0.0733] | 0.279 | 15/52/8 | no |
| hybrid_rrf_minus_semantic | p_at_5 | 0.0213 | [-0.0107, 0.0533] | 0.2645 | 15/50/10 | no |
| hybrid_rrf_minus_semantic | hit_at_5 | 0.04 | [-0.0133, 0.1067] | 0.3823 | 4/70/1 | no |
| hybrid_rrf_minus_semantic | mrr | 0.0589 | [0.0143, 0.1091] | 0.0176 | 13/58/4 | yes |
| hybrid_rrf_minus_semantic | recall_at_10 | 0.0368 | [0.0077, 0.0679] | 0.0167 | 13/59/3 | yes |
| hybrid_rrf_minus_keyword | p_at_5 | 0.04 | [0.0133, 0.0693] | 0.0078 | 16/55/4 | yes |
| hybrid_rrf_minus_keyword | hit_at_5 | 0.0533 | [0.0133, 0.1067] | 0.1191 | 4/71/0 | yes |
| hybrid_rrf_minus_keyword | mrr | 0.0919 | [0.0371, 0.1489] | 0.0011 | 17/55/3 | yes |
| hybrid_rrf_minus_keyword | recall_at_10 | 0.0331 | [-0.0086, 0.0786] | 0.1462 | 12/56/7 | no |

Reproduce: `python eval/baseline_compare.py` (from ai-service).
