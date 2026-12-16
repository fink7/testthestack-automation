# Running on a server

Everything runs in Docker on one small VPS (2 vCPU, 4 GB RAM, Ubuntu 24.04, EU region).

```
internet ──✗── server: only SSH (key only) is open
               ├─ n8n       127.0.0.1:5678 (editor via SSH tunnel), polls Telegram, calls the worker
               ├─ worker    Docker network only: pricing pages, Claude, GitHub
               └─ postgres  Docker network only
cron 03:30 ── backup.sh ── encrypted (age) ──► Cloudflare R2, 30 days
healthchecks.io ◄── ping after every daily run and every backup; no ping = email/Telegram alarm
```

## Decisions

- **EU region.** The 62 approved prices were read from Slovenia; several pages (Ahrefs, Semrush, SE Ranking, Surfer, SiteGround, Framer) show EUR to a European visitor. A US server would see other currencies and every source would need a new baseline.
- **Nothing accepts connections from the internet.** Telegram buttons keep using long polling, so no webhook and no public URL are needed. The n8n editor is opened through an SSH tunnel. Smaller attack surface than a public editor, and no DNS change.
- **The outside monitor is the alarm of last resort.** n8n already reports errors to Telegram, but a dead server reports nothing. The worker pings healthchecks.io after each daily run (`/fail` with the errors when a step failed); a missing ping raises the alarm.
- **Backups are encrypted to a public key.** The private key stays off the server, so a leaked bucket or a compromised server does not expose old backups.
- **Restarts need no person.** Docker starts on boot, every container has `restart: unless-stopped`, the worker has a health check.

## Setup

What the owner does (accounts, payments, keys): create the VPS with an SSH key, a healthchecks.io account with two checks, an R2 bucket with a token for that bucket only, and an age key pair on the own computer (`age-keygen -o monitor-backup.key`, age 1.4 or newer; the printed `age1...` public key goes to `.env`).

1. `ssh ubuntu@SERVER 'sudo bash -s' < deploy/setup-server.sh` (root@ and no sudo where the provider gives root), then log in as `monitor`.
2. `git clone https://github.com/fink7/testthestack-automation.git && cd testthestack-automation`, copy `.env` over SSH (`scp`), `chmod 600 .env`.
3. **Before moving anything, check that the pages look the same from a datacenter:**
   `docker compose -f compose.server.yml run --rm --no-deps worker node src/probe.ts`
   and compare the `$`/`€` counts and `CHALLENGE` flags with `docs/source-feasibility.md`. A source that now shows a bot check or another currency stays manual or gets a new baseline.
4. Stop the local stack first (two n8n instances would both read the same Telegram updates), back it up locally, restore it on the server with `deploy/restore.sh`, or start empty and re-approve the baseline.
5. `docker compose -f compose.server.yml up -d --build`, import and activate the workflows (`n8n import:workflow`), switch on `daily-price-check` and `weekly-dates`.
6. Cron (`crontab -e` as `monitor`): `30 3 * * * /home/monitor/testthestack-automation/deploy/backup.sh >> /home/monitor/backup.log 2>&1`
   Test a backup without touching the live stack (the key goes over SSH as stdin and never lands on the server):
   `ssh monitor@SERVER "cd testthestack-automation && RESTORE_PROJECT=restoretest deploy/restore.sh /dev/stdin" < monitor-backup.key`, compare the row counts and `n8n list:workflow` with the live stack, then `docker compose -p restoretest -f compose.server.yml down -v && docker volume rm restoretest_n8n_data`.
7. Phase 7: the weekly report needs `D1_READ_TOKEN` and `GSC_KEY_JSON` in `.env` (see `.env.example`), then `docker compose -f compose.server.yml up -d worker`. Import and activate `weekly-report` like the others. To run a workflow from the command line while n8n is running, give the CLI another task broker port: `docker exec -e N8N_RUNNERS_BROKER_PORT=5690 monitor-n8n-1 n8n execute --id=ttsWeeklyReport1`.
8. n8n editor from your computer: `ssh -N -L 5678:127.0.0.1:5678 monitor@SERVER`, then http://localhost:5678.

## Done when

- one restore from R2 into a fresh stack has worked (done 2026-12-15: 148 runs, 63 approved prices, 3 proposals and 4 workflows, identical to the live stack);
- `sudo reboot` brings every container back with no command (done 2026-12-15);
- 14 days with no manual step, or an alarm for every problem.
