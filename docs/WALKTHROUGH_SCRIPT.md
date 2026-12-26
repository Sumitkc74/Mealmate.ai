# MealMate recorded walkthrough — script

A short screen-recording script (about 3–4 minutes) showing the app
as a guest first, then signed in. Record at a phone width (390px)
or desktop; keep the cursor slow and pause on each result. Nothing
here needs the generative demo flag — it stays off unless the owner
enables it (see `GENERATIVE_DEMO_PROPOSAL.md`).

## 0. Setup (before recording)

- Open the site signed out, with a fresh browser profile so the
  tour offer and guest state are clean.
- Have a demo account ready to sign in with (never a real account).
- Optional: put 3–4 items in the guest pantry first (rice, egg,
  peas, soy sauce) so the demo answer is personal.

## 1. Guest first look (0:00–0:40)

- Land on the home page. Say: "MealMate plans meals around what you
  already have. You can try it without an account."
- Open Recipes, search "rice", open one recipe: show ingredients,
  time, and the image credit line.
- Open Pantry as a guest and add "rice" and "egg". Say: "Guest data
  stays in this browser until you sign in."

## 2. Guest AI demo, no quota (0:40–1:20)

- Open the AI assistant. Point at the label: fixed demo questions,
  answered live in the browser by a local TF-IDF recommender over
  real recipes — nothing is sent to Gemini.
- Tap "What dinner can I make from my pantry?" Show the ranked
  picks, the matched ingredients, and "10 demo answers left today".
- Say: "Signed-in users get the real AI chat; guests get this
  limited, honest demo."

## 3. Planner + sustainability (1:20–2:10)

- Open Planner, add two dinners to the week (drag or picker).
- Show the Sustainability panel: CO₂, estimated cost, matched
  ingredient share, and the currency switcher (USD/NPR/EUR) with
  the rate source and date line under it.
- Say: "Costs are labelled estimates. Conversion uses daily
  reference rates when they load, and says so; otherwise it uses
  the built-in approximate rate and labels that too."

## 4. Grocery list + reference prices (2:10–2:50)

- Generate the grocery list from the plan. Check one item off.
- Open Prices: enter a price for one line, then show an online
  reference price suggestion with its source and month (USD: BLS
  averages; NPR: WFP Nepal market medians). Tap "Use this price"
  on one line only.
- Say: "Suggestions never overwrite a price you entered."

## 5. Sign in: guest data migrates (2:50–3:30)

- Sign in with the demo account. Show the guest pantry/recipe/plan
  now in the account, merged with anything already there.
- Say: "Signing in uploads the guest data once and clears the
  local copy; anything that fails is kept for the next sign-in."

## 6. Offline edit syncs back (3:30–4:00)

- Turn the browser offline (DevTools → Network → Offline), check
  off a grocery item, show the offline notice.
- Go back online; show the edit sync and the notice clear.
- Close: "Guests, signed-in, and offline edits all end up in one
  place — and every number on screen says where it came from."

## Do not show / say

- Do not enable the generative demo for the recording unless the
  owner has decided to spend quota on it.
- Do not present demo/test accounts, prices, or footprints as real
  users, store prices, or measured emissions — they are labelled
  estimates and averages.
