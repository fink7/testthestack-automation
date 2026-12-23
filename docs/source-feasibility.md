# Can the pricing pages be read automatically?

First run: December 14, 2026, from Slovenia, with headless Chromium (Playwright). One source = one official page. `robots.txt` is respected and bot protection is never bypassed.

**Result: 17 of 19 sources are automatic, 2 stay manual.** The go threshold was 12.

| Tool | Mode | Currency seen | Published prices found | Notes |
|---|---|---|---|---|
| ActiveCampaign | auto | USD | yes | shows "--" until the prices load; the reader waits for them (since 2026-12-23) |
| Ahrefs | auto | EUR | EUR yes, USD not shown | |
| beehiiv | auto | USD | yearly yes | monthly price needs a click on the billing toggle; yearly billing shows only the price per month, so code multiplies it by 12 for the yearly total |
| Brevo | auto | USD | yes | official `pricing.md`; it says "generated on 2026-09-29", so check its age on every run. Above 5,000 emails it gives only the extra on top of the base price, so code adds the two; on 2026-12-23 all 24 sums matched the price slider on brevo.com/pricing |
| Framer | auto | USD | yes | showed EUR until 2026-12-14; since 2026-12-15 USD on some visits and EUR on others, always the same number, so only the number is compared (`anyCurrency`) |
| Hostinger | auto | USD | yes | |
| Jasper | auto | USD | yes | |
| Kit | auto, since 2026-12-15 **manual** | USD | yearly yes | monthly price needs a click; blocks the server, see below |
| Mailchimp | auto | USD | entry price yes | official `?currency=USD`; `/en/` keeps the server off the French page; higher tiers need the contact selector. From 5,001–10,000 contacts up the page leads with a 12-month offer; the price after it is watched under its own key (`…-regular`) |
| MailerLite | auto | USD | yes | |
| SE Ranking | auto | EUR | yes | |
| Semrush | auto | EUR | EUR yes, USD not shown | |
| SiteGround | auto | EUR | yes | redirects to the EU site |
| Substack | auto | % | yes | "keep 90%"; the help center article is behind bot protection |
| Surfer | auto | EUR | yes | |
| systeme.io | auto | USD | monthly yes | yearly price needs a click |
| Wix | auto | USD | USD yes, EUR not shown | the "Offer valid until ..." line comes and goes over unchanged prices; sales show only inside an account, so check those by hand |
| Bluehost | **manual** | – | – | `robots.txt` request returns 403, so we don't load the page |
| Squarespace | **manual** | EUR | no | shows automated sessions different prices, see below |

**From the server (2026-12-15).** Kit and Semrush were readable from a home connection but not from the VPS: Kit answers 403 to the datacenter IP (robots.txt included), Semrush shows a bot check. Both became **manual**; bot protection is not worked around. Mailchimp redirects the server to its French page (USD amounts unchanged) and SiteGround to de.siteground.com (same EUR amounts). 15 of 19 sources are automatic.

**Kit, by hand.** The website's email cost calculator uses Kit Creator at 1,000, 3,000, 5,000 and 10,000 subscribers, monthly and yearly. No machine checks these eight prices: compare https://kit.com/pricing with `emailPlans` in the website's `kit.json` (the Monday reminder in Telegram says so too).

## Finding: a price can differ by visitor

Five automated visits to Squarespace showed €9 / €14 / €21 a month. On the same day and from the same connection, a regular Chrome profile showed €11 / €17 / €29 with a 30% offer, which is what the site publishes. We don't know the cause (new visitor, automated browser, price test or account).

A monitor that trusted repeat reads would have "corrected" three right prices to wrong ones. So:

- repeating the same automated read confirms that a reading is stable, not that readers see it;
- a source becomes automatic only after its first reading matches what a person sees in a regular browser;
- every proposed change links to the page, and the approval step asks the reviewer to open it.

## Second run and comparison with a regular browser

Same day, about 14 minutes after the first run (`npm run compare`):

- no amount changed on any of the 17 automatic sources;
- the text of 2 pages changed without a price change (Ahrefs: rotating banner, SiteGround: a chat prompt). A plain hash of the whole page would call the model for nothing, so phase 1 hashes only the pricing part.

Comparison with a regular, everyday Chrome profile:

| Result | Sources |
|---|---|
| same amounts | 15 of 16 compared |
| different, cause known | beehiiv: the profile carries our own referral, so the page adds 20% off ($49 → $39.20). The automated reading shows the regular price, which is the one we want |
| not compared | SE Ranking: a logged-in visitor is redirected to the account area |

A person's browser is therefore not automatically the truth either: logins, referrals and cookies change prices too. The reviewer should compare in a private window.

## Limits of this test

- "Found" means the amount appears on the page. It doesn't prove that it belongs to the right plan; that is checked in phase 1.
- Both runs were on the same day, so day-to-day changes are still unmeasured.
- The Squarespace difference is still unexplained.
