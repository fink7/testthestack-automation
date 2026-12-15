#!/usr/bin/env bash
# Restores a backup made by backup.sh into this server's stack, replacing the database and n8n data.
#   deploy/restore.sh KEY_FILE [BACKUP_NAME]
# KEY_FILE is the age private key (copy it to the server for the restore, delete it afterwards).
# Without BACKUP_NAME the newest backup is used.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
key=${1:?usage: deploy/restore.sh KEY_FILE [BACKUP_NAME]}
name=${2:-$(rclone lsf "$BACKUP_REMOTE/" --include 'monitor-*.tar.age' | sort | tail -1)}
[ -n "$name" ] || { echo "no backup found in $BACKUP_REMOTE"; exit 1; }
echo "restoring $name"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
rclone copy "$BACKUP_REMOTE/$name" "$work/"
age -d -i "$key" "$work/$name" | tar xf - -C "$work"

compose="docker compose -f compose.server.yml"
$compose stop n8n worker
$compose up -d postgres
until $compose exec -T postgres pg_isready -U monitor >/dev/null; do sleep 1; done
$compose exec -T postgres pg_restore -U monitor -d monitor --clean --if-exists --no-owner < "$work/monitor.dump"
docker run --rm -v monitor_n8n_data:/data -v "$work":/in alpine sh -c 'rm -rf /data/* /data/.[!.]* 2>/dev/null; tar xzf /in/n8n_data.tgz -C /data && chown -R 1000:1000 /data'
$compose up -d
echo "restored $name; check n8n and: $compose exec -T postgres psql -U monitor -c 'select count(*) from runs'"
