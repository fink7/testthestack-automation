# Test the Stack automation

Price monitoring for [testthestack.com](https://testthestack.com), a site with hands-on tests of tools for starting a website or newsletter. The goal: read official pricing pages every day, propose a fix when a published price goes out of date, and change nothing without human approval.

**Status:** phase 1 (reading and comparison) in progress – the first full run (2026-12-14) read all 62 watched prices on 17 pages with valid evidence, for $0.32 with Claude Opus 5.5. Every price is compared with the live page by a person before it becomes the baseline. Phase 0: 17 of 19 pricing pages can be read automatically. See [docs/source-feasibility.md](docs/source-feasibility.md).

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

## Run the probe

```
npm install
npx playwright install chromium
npm run probe            # every automatic source
npm run probe -- kit wix # only these
npm run compare          # newest run vs the previous reading
```

Page snapshots are written to `data/`, which is git-ignored: they are copies of vendor pages and are not ours to publish.
