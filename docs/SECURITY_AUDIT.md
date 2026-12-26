# MealMate security audit notes

Last updated Dec 25, 2026. Local/static review only — no live
environment was changed, no credentials were used, and nothing was
deployed by writing this.

## Dependency vulnerability scan: BLOCKED in this environment

- `npm audit` (server and client) failed with registry 403
  `policy_denied` from this VM's egress policy (Dec 25, 2026), so
  **no audit result exists** — do not quote "0 vulnerabilities"
  from this page. Re-run where registry access works:
  `cd server && npm audit` and `cd client && npm audit`
  (Windows: same commands in PowerShell from the repo folder).
- `pip-audit` is not installed in the AI venv and was not installed
  for this review. Owner-run equivalent:
  `pip install pip-audit && pip-audit -r ai-service/requirements.txt`.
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

1. Run `npm audit` / `pip-audit` where registry access works; fix
   only with a full test run after.
2. Consider exact pins for Python requirements after the next
   known-good deploy.
3. Wire `record_llm_tokens` into Gemini call sites (cost
   visibility; see `docs/PERFORMANCE_RELIABILITY.md`).
