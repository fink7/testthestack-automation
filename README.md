# Test the Stack price monitor

An AI-assisted pipeline that keeps the prices on [testthestack.com](https://testthestack.com) correct, and changes nothing without a person's approval.

**The problem.** The site tests tools for starting a website or newsletter. About 40 articles quote around 1,800 amounts for 19 tools, and vendors change prices, run sales and redesign pricing pages without notice. Checking them by hand takes hours and still misses things.

**The solution, in three sentences.** Every morning n8n asks a TypeScript worker to read 17 official pricing pages with Playwright; when a page's text changes, Claude extracts the watched prices as JSON with a word-for-word quote for each, and plain code rejects any price the quote does not prove. A change seen on two days becomes a pull request with edits Claude proposed and code checked, and a Telegram message with Approve and Reject buttons. Approve merges exactly the commit the message showed, after a green build, and GitHub Actions deploys the site.

```mermaid
flowchart LR
  A[n8n, 07:00] --> B[Worker: Playwright reads 17 pages]
  B -->|same text as last time| C[Done, no AI call]
  B -->|text changed| D[Claude: prices as JSON + quotes]
  D --> E[Code: quote on page, right plan,<br/>right billing view, exact amount]
  E --> F{Differs from<br/>approved price?}
  F -->|no| C
  F -->|yes, seen on 2 days| G[Claude proposes edits<br/>code keeps only safe ones]
  G --> H[Pull request + build check]
  H --> I[Telegram: old → new, quote,<br/>Approve / Reject]
  I -->|Approve| J[Merge that SHA → deploy<br/>→ live check → IndexNow]
  I -->|Reject| K[Close PR, keep baseline,<br/>store the reason]
```

**Stack:** TypeScript (Node 24), Playwright, PostgreSQL, Claude API (Opus 5.5), n8n, Telegram Bot API, GitHub API and Actions, Cloudflare Workers, Python for evaluation scoring, Docker Compose.

## Results so far

Measured on 2026-12-14 and 2026-12-15. The monitor runs on a local computer until it moves to a server, so this is two days of data, not a month.

| What | Number |
|---|---|
| Pricing pages read automatically | 17 of 19. Bluehost refuses robots (403 on robots.txt), Squarespace shows an automated browser different prices than a person sees; both stay manual |
| Watched prices | 62, every one compared with the live page by a person before it became the baseline |
| Runs that ended in an error or "needs review" | 0 of 108 (17 pages a day, some read several times while building) |
| Claude calls on day 2 (real pages) | 1 of 17 pages: the other 16 had the same text, so the stored reading was reused |
| Claude cost, all calls in the database | $0.52 (28 calls); day 1 full read $0.46, day 2 real pages $0.02 |
| Real price changes confirmed | 0. One page (Wix) added a sale banner with the same amounts; it waits for a second day like any change |
| Evaluation, chosen model | 179 of 181 prices correct, 0 wrong prices accepted, 0 of 29 changes missed, 0 of 6 prompt-injection attacks worked |
| Pull request to live site (test change) | Opened 11:23:34, approved and merged 11:24:42, deployed by GitHub Actions in about a minute |
| Tests | 35 TypeScript tests (real Postgres, local Chromium) + 6 Python scorer tests, run in CI |

Monthly cost and time from a real price change to a published fix will be added once they are measured, not estimated.

## Screenshots

**Daily check in n8n:** a schedule (or Run now) calls the worker, which reads every page; n8n writes a summary and one message per confirmed change and sends them to Telegram.

![n8n daily price check workflow](docs/img/n8n-daily-price-check.png)

**Approval in n8n:** reads Telegram buttons and replies from one allowed chat, then calls the worker to merge, reject or store the reason, and replaces the buttons with the result.

![n8n change approval workflow](docs/img/n8n-change-approval.png)

**The pull request the monitor opened** in the website's repository for the end-to-end test ($20 → $25 on an invented tool whose only article is a draft):

<img src="docs/img/pull-request.png" alt="Pull request opened by the price monitor" width="700">

## Key decisions

- **Claude reads, code decides.** Claude only turns page text into JSON. Every price needs a quote, and code checks that the quote is on the page, in the right billing view, names the plan and contains the amount. Claude has no tools; text on a page that tries to instruct it can at worst produce a reading that fails verification.
- **No AI call when nothing changed.** The page text is hashed; an unchanged page reuses the stored reading. Cost follows how often vendors change pages, not how many pages are watched.
- **A change must be seen on two days.** Sales, A/B tests and regional pages make a single reading unreliable. A missing price, another currency or a jump over 50% goes to a person instead.
- **The model was chosen by an evaluation, not by habit.** Opus 5.5 was the only model that met every goal (table below). It costs more per call, but it is called rarely, and every false alarm costs a person's time.
- **Proposed edits pass a guard.** An edit may only replace an old price with its new one (or a value code derived) inside one paragraph, row or field. Sentences that record a test, a checkout or a date stay as written; those become a checklist in the pull request.
- **Approval is idempotent.** The button carries the commit SHA the person saw. The worker merges only that SHA, only with a green build, under a row lock, so a double tap merges once and a branch that moved cannot be merged.
- **The report agent picks its data, code owns every number.** Seven read-only tools return totals, changes in % and the previous period already computed; after the agent writes, code checks that every number in the text appears in a tool result and gives it one round to fix the rest.
- **n8n orchestrates, code does the work.** Schedules, retries, Telegram and error alerts are in n8n where they are easy to see and change; reading, verification and Git operations are in tested TypeScript.

## Limits

- Two days of real data. No real price change has gone through the full path yet; the end-to-end test used an invented tool on a draft page.
- 130 amounts in the articles are not watched (higher tiers, checkout totals with VAT, USD on pages that show EUR from this location). The watch lists are being widened.
- The evaluation is one run per model, and the prompt and rules were written while looking at the same 17 pages.
- It runs on a local computer, so a day the computer is off is a day not checked. A server is next.

## What I would do differently

- Build the evaluation set before writing the prompt and verification rules, so the test pages are not the pages the rules were tuned on.
- Log every Claude call from the start, including dry runs from the command line. The dry-run tool does not write to `llm_calls`, so its cost ($0.18) is known only from its output.
- Plan for a server from day one. Telegram buttons use long polling only because nothing on the local computer is reachable from the internet.
- Register watched prices while writing articles rather than afterwards; that would have avoided most of the 130 unwatched amounts.

## Roadmap

- Phase 6 (done): a VPS with Docker, encrypted backups, an outside monitor; Telegram stays on long polling.
- Phase 7 (done, in its first weeks): a read-only MCP server and a weekly report agent, see [Weekly report and MCP server](#weekly-report-and-mcp-server).
- Phase 8: a separate small project: enquiry form → Claude → HubSpot → draft reply → approval.

---

# Details

## How a check works

1. Playwright reads the pricing section in every billing view. A bot check, an HTTP error, a changed layout, prices that never load or a billing switch that changes nothing is reported as "needs review", never as "no change".
2. If the text is the same as last time, the stored reading is reused and Claude is not called.
3. Otherwise Claude finds the watched prices and returns JSON with a word-for-word quote for each one. It has no tools and cannot do anything else. Prices in a Markdown table are read by code, which also does the sums a page leaves to the reader: base price plus the extra for more emails (Brevo) and twelve monthly payments (beehiiv).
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

**Coverage.** `npm run coverage` lists amounts the articles attribute to a tool that no watched price explains. On 2026-12-15: 130, mostly higher tiers, checkout totals with VAT, and USD amounts on pages that show us EUR. The monitor watched 62 prices then; widening the watch lists is ongoing work, and new articles register their prices as they are written. The list now has every price the website's email cost calculator uses, except Kit's: Kit blocks the server, so the Monday reminder says which of its tiers to check by hand.

**Running it locally:**

```
docker compose up -d --wait      # Postgres and n8n (http://127.0.0.1:5678)
npm run serve                    # worker API on 127.0.0.1:8787, n8n reaches it through host.docker.internal
npm run n8n:build                # writes n8n/*.json from scripts/build-n8n.ts; import with n8n import:workflow
```

Telegram buttons are read by long polling, so nothing on this computer is reachable from the internet. On a server (phase 6) a webhook behind Cloudflare Tunnel replaces it.

A note from setting it up: the antivirus on the development computer inspects HTTPS and signs it with its own root certificate. Windows trusts it, the n8n container did not, so calls to Telegram and GitHub failed with "unable to verify the first certificate". The fix is to give the container that public root certificate (`certs/local-ca.pem`, `NODE_EXTRA_CA_CERTS`), not to switch verification off.

## Weekly report and MCP server

Seven read-only tools in `src/report/tools.ts`, used in two ways:

| Tool | Source |
|---|---|
| `price_changes`, `watched_prices`, `monitor_health`, `llm_costs` | the monitor's Postgres |
| `affiliate_clicks` | Cloudflare D1, where the website's Worker counts clicks on /go/ links and marks which ones look like a real browser click |
| `search_performance`, `search_near_first_page` | Google Search Console API |

**MCP server** (`src/mcp.ts`, stdio). It runs inside the worker container and Claude Code reaches it through SSH, so no port is opened:

```json
{ "command": "ssh", "args": ["-T", "monitor@SERVER", "docker exec -i monitor-worker-1 node src/mcp.ts"] }
```

Then questions like "what got more expensive this month?" or "which pages bring affiliate clicks?" are answered from the live data.

**Weekly report agent** (`src/report/agent.ts`). On Monday at 09:00 n8n calls the worker; Claude decides which tools to call (in parallel where it can), answers six standing questions (prices, monitor health, cost, clicks, Google, at most three actions) and writes the report in Slovenian. The loop is written by hand, not with the SDK's tool runner, because the loop is where the limits live:

- **read-only by construction:** fixed SQL with bound parameters in read-only transactions with a 10 s timeout, a D1 token with read permission only, the Search Console read-only scope;
- **at most 10 model calls and $0.75 per report**, checked after every call;
- **number check:** every number in the text must appear in a tool result (rounding allowed). Numbers that do not are sent back once; if they remain, the report is still delivered, marked unverified, with the numbers listed;
- **refusals and cut-off answers are errors**, which n8n reports in Telegram, never an empty report;
- **one report per day:** a second run returns the stored one without a new model call.

The report is stored in Postgres, saved in the website repository under `reports/analitika/` (outside the site build, so nothing is deployed) and its summary goes to Telegram. First run, 2026-12-16, without click and Search Console data yet: 2 model calls, $0.10, every number verified.

**What the number check does not catch:** a number that exists in the data but is used for something else ("4 packages" passes because a 4 appears elsewhere). It stops invented and miscalculated numbers, not every wrong sentence; the summary still gets a human read.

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
