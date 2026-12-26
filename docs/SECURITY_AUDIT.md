# MealMate security audit notes

Last updated Dec 26, 2026. Local/static review only — no live
environment was changed, no credentials were used, and nothing was
deployed by writing this.

## Dependency vulnerability scan: BLOCKED in this environment

Attempt log (exact results/blockers; no result is claimed):

- Dec 25, 2026: `npm audit` (server and client) failed with registry
  403 `policy_denied` from this VM's egress policy.
- Dec 26, 2026: `npm audit --json` was re-run in both `server/`
  and `client/` and failed again with registry 403
  `policy_denied` (`POST /-/npm/v1/security/audits/quick not
  permitted by policy`). No audit output was produced.
  `pip-audit` is not installed (below).
- Dec 26, 2026: offline/alternative scanners already present were
  checked on PATH — `pip-audit`, `osv-scanner`, `trivy`, `grype`,
  `syft`, and `safety` are all **not installed**. Nothing was
  installed to work around this (no blind installs from a blocked
  registry), and no `npm audit fix` (with or without `--force`) was
  applied.
- Therefore **no audit result exists** — do not quote
  "0 vulnerabilities" from this page. Re-run where registry access
  works: `cd server && npm audit` and `cd client && npm audit`
  (Windows: same commands in PowerShell from the repo folder).
  Owner-run Python equivalent:
  `pip install pip-audit && pip-audit -r ai-service/requirements.txt`.
  If fixes are applied later, use only non-breaking
  `npm audit fix` (never `--force` blind) and re-run the full
  server/client/AI test suites before pushing.

### CI audit job (add via GitHub web UI; not edited locally)

`.github/workflows/ci.yml` already has a local diff, and the
push tooling used for this repo cannot push workflow files, so the
workflow was **not** edited for this. Paste this job under `jobs:`
in `.github/workflows/ci.yml` through the GitHub web UI instead.
It is report-only (`continue-on-error: true`) for the first runs so
a pre-existing finding does not block unrelated pushes; remove that
line once the findings are triaged and fixed, so high/critical
findings then fail CI.

```yaml
  dependency-audit:
    name: Dependency audit (npm + pip)
    runs-on: ubuntu-latest
    continue-on-error: true
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: npm
          cache-dependency-path: |
            server/package-lock.json
            client/package-lock.json
      - name: Audit server dependencies
        working-directory: server
        run: npm audit --audit-level=high
      - name: Audit client dependencies
        working-directory: client
        run: npm audit --audit-level=high
      - uses: actions/setup-python@v5
        with:
          python-version: '3.12'
          cache: pip
          cache-dependency-path: ai-service/requirements*.txt
      - name: Audit AI service dependencies
        working-directory: ai-service
        run: |
          pip install pip-audit
          pip-audit -r requirements.txt
```

Caveat: `pip-audit -r requirements.txt` audits what the
lower-bound pins resolve to at CI time, not an exact deployed
lockfile (there is none for Python yet — see pinning note below),
so treat it as an early-warning scan, not a deployed-state proof.

- No forced upgrades were made: upgrading blind, without the audit
  output and a full test run, risks breaking the build for no proven
  gain. Lockfiles are present and current-format (lockfileVersion
  3; server 655 packages, client 877 packages including dev).
- Python requirements are mostly lower-bound pins (`fastapi>=0.115`,
  `uvicorn>=0.32`, `pydantic>=2.9`, `httpx>=0.27`,
  `google-generativeai>=0.8`; `scikit-learn`/`numpy` unpinned for
  wheel availability). Lower bounds mean fresh installs get current
  patched versions, but also mean builds are not reproducible;
  pinning exact versions after a known-good deploy is the safer
  long-term posture. `opentelemetry-api` is capped `<1.46` for a
  documented compatibility break.

## Static checks run Dec 25, 2026 (local working tree)

- No `eval(`, `child_process`, or `dangerouslySetInnerHTML` in
  server/client/AI source (regex `.exec(` hits only).
- No `Math.random` in server source (token/ID generation does not
  rely on it).
- Existing controls verified present in tree (not re-audited line by
  line here): helmet, CORS, CSRF origin middleware, rate limiting
  with read-only GET exemption, per-account AI cost limiter, SSRF
  guard, backup/restore auth, httpOnly session cookie, zod input
  validation, prompt-guard rules for LLM inputs, magic-byte image
  validation in sibling projects' pattern. Dedicated tests exist
  (`csrfOrigin`, `ssrfGuard`, `rateLimitExemption`, `aiMonitoring`,
  `securitySettings`, AI `test_security.py`).

## Open items for the owner

1. Run `npm audit` / `pip-audit` where registry access works (or add
   the CI audit job above via the GitHub web UI and read its first
   report); fix only with a full test run after.
2. Consider exact pins for Python requirements after the next
   known-good deploy.
3. Wire `record_llm_tokens` into Gemini call sites (cost
   visibility; see `docs/PERFORMANCE_RELIABILITY.md`).
