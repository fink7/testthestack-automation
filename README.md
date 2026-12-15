# Test the Stack automation

Price monitoring for [testthestack.com](https://testthestack.com), a site with hands-on tests of tools for starting a website or newsletter. The goal: read official pricing pages every day, propose a fix when a published price goes out of date, and change nothing without human approval.

**Status:** phases 1 (reading and comparison), 2 (evaluation) and 4 (from change to approval) are done and run on a local computer; a server follows in phase 6. On the second day (2026-12-15) 16 of 17 pages were unchanged and Claude was not called; one page (Wix) gained a sale banner with the same amounts, which is now waiting for a second day like any other change. The first full run (2026-12-14) read all 62 watched prices on 17 pages with valid evidence, for $0.32 with Claude Opus 5.5. A person compared the prices with the live pages before they became the baseline. Phase 0: 17 of 19 pricing pages can be read automatically. See [docs/source-feasibility.md](docs/source-feasibility.md).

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

## From change to approval

```
n8n 07:00 → worker /daily → read 17 pages (3 tries on network errors, one page never stops the others)
  → change seen on two days → Claude proposes old → new text pairs for the website's files
  → code keeps only safe edits → branch price/<tool>-<date>-<id>, one commit, pull request
  → Telegram: old → new, quote, link, ✅ Approve / ❌ Reject
  → Approve: merge exactly that commit, only with a green build → GitHub Actions deploys
  → Reject: close the pull request, keep the old baseline, ask why
```

**What code checks before an edit goes into a pull request** (`src/guard.ts`, tested in `tests/guard.test.ts`):

- the edit stays inside one paragraph, table row or frontmatter field of the tool's own JSON file or an article that names the tool, and its old text is there exactly once;
- it adds no link, HTML, component or code, and no quote or `#` to the frontmatter;
- every new number is a new price from the page or a value code derived (yearly saving, monthly equivalent, percent);
- it replaces an old price with its new one;
- the sentence does not record a test, a checkout, a screenshot, an invoice or a date. History stays as written.

Everything else becomes a checklist in the pull request for a person. Dates are set by code: `pricingCheckedOn` of the tool and `updatedDate` of each article whose text changed.

**A dry run on the real articles** (`npm run propose -- kit creator-1000-monthly=45 creator-1000-yearly=450`, a pretend price, nothing written): Claude proposed 38 edits; code applied 35 in 17 files, including the derived "save $90" and "about $37.50/month", and refused 3 because the sentence records a test or a date. Claude listed 17 more places for a person ("about twice as much as MailerLite", screenshot captions, sentences with a check date) and code flagged one more. One call, $0.18, 54 s. The first version accepted only 13: it required the old text to be unique in the whole file, and short phrases such as "against $39 for Kit Creator" appear in both the description and the body. Edits are now applied inside their own block, and the block must be unique instead.

**End-to-end test (2026-12-15)** with an invented tool, "Monitor Test", whose pricing page runs on the development computer and whose only article is a draft the production build leaves out, so no false price can reach the live site:

- $20 → $25, seen on two days: n8n sent the summary and a message with buttons, the worker opened a pull request with three edits by code (description, body, table) and the date set by code. One tap on Approve in Telegram merged it after the build check passed, GitHub Actions deployed, the branch was deleted and $25 became the new baseline.
- $25 → $30: Reject closed the pull request without a merge, the baseline stayed $25, the reason typed as a reply in Telegram was stored, and the next check did not raise the same change again.
- Worker stopped: the scheduled run failed at "Check all prices" after three tries and the error workflow sent the workflow name, the step and the error to Telegram.

One thing learned: `n8n execute` on the command line does not reliably run the error workflow, because n8n starts it asynchronously and the command exits first. The error path was tested with a real scheduled run instead.

**Approving is safe to repeat.** The button carries the commit SHA the message showed. The worker merges only that SHA (GitHub refuses if the branch moved), only with a green build, and holds a row lock, so a double click merges once. A pull request whose price changed again on the page is closed and cannot be approved. A rejected change is not proposed again; a different new price is.

**Coverage.** `npm run coverage` lists amounts the articles attribute to a tool that no watched price explains. On 2026-12-15: 130, mostly higher tiers, checkout totals with VAT, and USD amounts on pages that show us EUR. The monitor watches 62 prices; widening the watch lists is ongoing work, and new articles register their prices as they are written.

**Running it locally:**

```
docker compose up -d --wait      # Postgres and n8n (http://127.0.0.1:5678)
npm run serve                    # worker API on 127.0.0.1:8787, n8n reaches it through host.docker.internal
npm run n8n:build                # writes n8n/*.json from scripts/build-n8n.ts; import with n8n import:workflow
```

Telegram buttons are read by long polling, so nothing on this computer is reachable from the internet. On a server (phase 6) a webhook behind Cloudflare Tunnel replaces it.

A note from setting it up: the antivirus on the development computer inspects HTTPS and signs it with its own root certificate. Windows trusts it, the n8n container did not, so calls to Telegram and GitHub failed with "unable to verify the first certificate". The fix is to give the container that public root certificate (`certs/local-ca.pem`, `NODE_EXTRA_CA_CERTS`), not to switch verification off.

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
