#!/usr/bin/env bash
# Restores a backup made by backup.sh.
#   deploy/restore.sh KEY_FILE [BACKUP_NAME]
# KEY_FILE is the age private key (copy it to the server for the restore, delete it afterwards).
# Without BACKUP_NAME the newest backup is used.
#
# By default this replaces the live stack's database and n8n data. To test a backup without
# touching the live stack, restore into a separate project:
#   RESTORE_PROJECT=restoretest deploy/restore.sh KEY_FILE
# That starts only the test project's postgres and fills its own n8n volume; its n8n is never
# started, so it cannot poll Telegram alongside the live one. Remove it afterwards with
#   docker compose -p restoretest -f compose.server.yml down -v
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
key=${1:?usage: deploy/restore.sh KEY_FILE [BACKUP_NAME]}
name=${2:-$(rclone lsf "$BACKUP_REMOTE/" --include 'monitor-*.tar.age' | sort | tail -1)}
[ -n "$name" ] || { echo "no backup found in $BACKUP_REMOTE"; exit 1; }
project=${RESTORE_PROJECT:-monitor}
echo "restoring $name into project $project"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
rclone copy --s3-no-head "$BACKUP_REMOTE/$name" "$work/"
age -d -i "$key" "$work/$name" | tar xf - -C "$work"

compose="docker compose -p $project -f compose.server.yml"
[ "$project" = monitor ] && $compose stop n8n worker
$compose up -d postgres
# pg_isready already answers while a fresh volume is still being initialised; wait for a real query.
until $compose exec -T postgres psql -U monitor -d monitor -c 'select 1' >/dev/null 2>&1; do sleep 1; done
$compose exec -T postgres pg_restore -U monitor -d monitor --clean --if-exists --no-owner < "$work/monitor.dump"
docker volume create "${project}_n8n_data" >/dev/null
docker run --rm -v "${project}_n8n_data":/data -v "$work":/in alpine sh -c 'rm -rf /data/* /data/.[!.]* 2>/dev/null; tar xzf /in/n8n_data.tgz -C /data && chown -R 1000:1000 /data'
[ "$project" = monitor ] && $compose up -d
echo "restored $name into $project; check: $compose exec -T postgres psql -U monitor -c 'select count(*) from runs'"
