# Can the pricing pages be read automatically?

First run: December 14, 2026, from Slovenia, with headless Chromium (Playwright). One source = one official page. `robots.txt` is respected and bot protection is never bypassed.

**Result: 17 of 19 sources are automatic, 2 stay manual.** The go threshold was 12.

| Tool | Mode | Currency seen | Published prices found | Notes |
|---|---|---|---|---|
| ActiveCampaign | auto | USD | yes | |
| Ahrefs | auto | EUR | EUR yes, USD not shown | |
| beehiiv | auto | USD | yearly yes | monthly price needs a click on the billing toggle |
| Brevo | auto | USD | yes | official `pricing.md`; it says "generated on 2026-09-29", so check its age on every run |
| Framer | auto | EUR | no | the page shows EUR, the site publishes USD |
| Hostinger | auto | USD | yes | |
| Jasper | auto | USD | yes | |
| Kit | auto | USD | yearly yes | monthly price needs a click |
| Mailchimp | auto | USD | entry price yes | official `?currency=USD`; higher tiers need the contact selector |
| MailerLite | auto | USD | yes | |
| SE Ranking | auto | EUR | yes | |
| Semrush | auto | EUR | EUR yes, USD not shown | |
| SiteGround | auto | EUR | yes | redirects to the EU site |
| Substack | auto | % | yes | "keep 90%"; the help center article is behind bot protection |
| Surfer | auto | EUR | yes | |
| systeme.io | auto | USD | monthly yes | yearly price needs a click |
| Wix | auto | USD | USD yes, EUR not shown | |
| Bluehost | **manual** | – | – | `robots.txt` request returns 403, so we don't load the page |
| Squarespace | **manual** | EUR | no | shows automated sessions different prices, see below |

## Finding: a price can differ by visitor

Five automated visits to Squarespace showed €9 / €14 / €21 a month. On the same day and from the same connection, a regular Chrome profile showed €11 / €17 / €29 with a 30% offer, which is what the site publishes. We don't know the cause (new visitor, automated browser, price test or account).

A monitor that trusted repeat reads would have "corrected" three right prices to wrong ones. So:

- repeating the same automated read confirms that a reading is stable, not that readers see it;
- a source becomes automatic only after its first reading matches what a person sees in a regular browser;
- every proposed change links to the page, and the approval step asks the reviewer to open it.

## Limits of this test

- "Found" means the amount appears on the page. It doesn't prove that it belongs to the right plan; that is checked in phase 1.
- The sources other than Squarespace have not yet been compared with a regular browser.
- Day-to-day text changes are not measured yet. That needs a second run on another day.
