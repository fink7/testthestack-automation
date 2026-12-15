#!/usr/bin/env bash
# Daily backup, run by cron on the server (see deploy/README.md):
#   database dump + n8n data (workflows, credentials, encryption key) → one encrypted file → Cloudflare R2.
# Encrypted with age to a public key; the private key never touches the server, so a stolen backup is unreadable.
# Keeps 30 days. Pings the outside monitor, so a backup that silently stops is noticed too.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
: "${BACKUP_AGE_RECIPIENT:?set BACKUP_AGE_RECIPIENT in .env}"
: "${BACKUP_REMOTE:?set BACKUP_REMOTE in .env, for example r2:monitor-backups}"

ping() { [ -n "${MONITOR_BACKUP_PING_URL:-}" ] && curl -fsS -m 10 --retry 3 "$MONITOR_BACKUP_PING_URL$1" >/dev/null || true; }
trap 'ping /fail' ERR

stamp=$(date +%Y-%m-%dT%H%M)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

docker compose -f compose.server.yml exec -T postgres pg_dump -U monitor --format=custom monitor > "$work/monitor.dump"
docker run --rm -v monitor_n8n_data:/data:ro -v "$work":/out alpine tar czf /out/n8n_data.tgz -C /data .
tar cf - -C "$work" monitor.dump n8n_data.tgz | age -r "$BACKUP_AGE_RECIPIENT" > "$work/monitor-$stamp.tar.age"

# --s3-no-head: the rclone 1.60 in Ubuntu checks the object after upload and R2
# answers that request with 501 Not Implemented; the upload itself is fine.
rclone copy --s3-no-head "$work/monitor-$stamp.tar.age" "$BACKUP_REMOTE/"
rclone delete --min-age 30d "$BACKUP_REMOTE/"
echo "backup monitor-$stamp.tar.age: $(du -h "$work/monitor-$stamp.tar.age" | cut -f1)"
ping ""
