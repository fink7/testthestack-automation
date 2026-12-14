# Test the Stack automation

Price monitoring for [testthestack.com](https://testthestack.com), a site with hands-on tests of tools for starting a website or newsletter. The goal: read official pricing pages every day, propose a fix when a published price goes out of date, and change nothing without human approval.

**Status:** phase 0 (feasibility) – 17 of 19 pricing pages can be read automatically. See [docs/source-feasibility.md](docs/source-feasibility.md).

## Run the probe

```
npm install
npx playwright install chromium
npm run probe            # every automatic source
npm run probe -- kit wix # only these
npm run compare          # newest run vs the previous reading
```

Page snapshots are written to `data/`, which is git-ignored: they are copies of vendor pages and are not ours to publish.
