# Gemini-generated response evaluation

**Status: BLOCKED — not run.** `GEMINI_API_KEY` was not set in the environment where this was prepared (checked for existence only), so no Gemini calls were made and there are no Gemini metrics to report. The local fallback text was not substituted.

Ready to run: 8 fixed scenarios, capped at 8 generations (hard cap 12), temperature 0, 300 output tokens each. See the protocol in `eval/eval_gemini.py`. Run with the key in the environment (never on the command line):

```powershell
cd mealmate/ai-service
.\.venv\Scripts\python.exe eval/eval_gemini.py --max-calls 8
```
