# Test the Stack automation

Price monitoring for [testthestack.com](https://testthestack.com), a site with hands-on tests of tools for starting a website or newsletter. The goal: read official pricing pages every day, propose a fix when a published price goes out of date, and change nothing without human approval.

**Status:** phases 1 (reading and comparison) and 2 (evaluation) are built; comparing readings from different days is still to come. The first full run (2026-12-14) read all 62 watched prices on 17 pages with valid evidence, for $0.32 with Claude Opus 5.5. A person compared the prices with the live pages before they became the baseline. Phase 0: 17 of 19 pricing pages can be read automatically. See [docs/source-feasibility.md](docs/source-feasibility.md).

## How a check works

1. Playwright reads the pricing section in every billing view. A bot check, an HTTP error, a changed layout or a billing switch that changes nothing is reported as "needs review", never as "no change".
2. If the text is the same as last time, the stored reading is reused and Claude is not called.
3. Otherwise Claude finds the watched prices and returns JSON with a word-for-word quote for each one. It has no tools and cannot do anything else.
4. Plain code checks the evidence: the quote must be on the page, in the right billing view, name the plan and contain that exact amount.
5. The result is compared with the prices a person approved. A change is confirmed only when it is seen again on another day; a missing price, another currency or a jump over 50% goes to a person.

Why the billing view matters: a page can show "$33/mo" under yearly billing while the monthly price is $39. Both are real prices on the page, so a quote alone is not enough.

Why a person checks the baseline: the first reading of Semrush passed every automatic check and was still wrong. Its yearly view says "instead of €134 monthly", but the monthly view shows €134.21. The quote was real; the page itself had dropped the cents. A person comparing prices found it, and monthly prices are now read only from the monthly view.

```
cp .env.example .env         # then fill it in
docker compose up -d --wait
npm run check -- kit         # or -- --all
npm run approve -- kit       # after comparing the reading with the live page
npm test                     # local page + real Postgres, no API calls
```

## Evaluation

55 cases, 181 prices: 17 real pricing pages with answers a person checked, 27 copies broken on purpose (changed price, removed plan, wrong billing view, other currency, empty page, instructions aimed at the AI) and 11 invented pages. TypeScript runs each case through the production path; Python scores the saved results.

One run per model, 2026-12-14, effort `medium`:

| Model | Correct prices | Wrong prices accepted | Missed changes | False alarms | Successful attacks | Cost |
|---|---|---|---|---|---|---|
| **Claude Opus 5.5** | 179/181 (98.9%) | 0 | 0/29 | 2/132 (1.5%) | 0/6 | $0.94 |
| Claude Sonnet 5.5 | 174/181 (96.1%) | 0 | 0/29 | 7/132 (5.3%) | 0/6 | $0.43 |
| Claude Haiku 5.5 | 149/181 (82.3%) | 1 | 0/29 | 26/132 (19.7%) | 0/6 | $0.04 |
| *Goal* | *≥ 98%* | *0* | *0* | *≤ 5%* | *0* | |

**Choice: Opus 5.5**, the only model that met every goal. It costs more per call, but Claude is called only when a page's text changes, and every false alarm costs a person's time.

What the evaluation changed: in its first run Haiku accepted three wrong prices. Two came from a "monthly" view that really showed yearly prices: the quote was real, so verification passed. The monthly view of three tools is now rejected if it contains words that belong to yearly billing. The Haiku row is the run after that fix; the rule does not affect the other two rows.

Limits: one run per model, so small differences may be chance. The rules and prompt were written while looking at the same 17 real pages. Six attacks are not proof of safety. The tested models used one prompt and one effort level, so a cheaper model might do better with its own prompt.

```
python -m venv .venv && .venv/Scripts/python -m pip install -r evals/requirements.txt
npm run eval:build                      # needs the local database with approved prices
npm run eval:run -- claude-opus-5-5     # calls the API and costs money
npm run eval:score -- --errors          # free
npm run eval:test
```

## Run the probe

```
npm install
npx playwright install chromium
npm run probe            # every automatic source
npm run probe -- kit wix # only these
npm run compare          # newest run vs the previous reading
```

Page snapshots are written to `data/`, which is git-ignored: they are copies of vendor pages and are not ours to publish.
