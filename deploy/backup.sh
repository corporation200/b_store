#!/bin/sh
# Sauvegarde quotidienne (à placer dans crontab : 0 3 * * * /opt/bois-aj/deploy/backup.sh)
set -e
APP_DIR=${APP_DIR:-/opt/bois-aj}
DEST=${DEST:-/var/backups/bois-aj}
STAMP=$(date +%Y%m%d-%H%M)
mkdir -p "$DEST"
sqlite3 "$APP_DIR/data/bois.db" ".backup '$DEST/bois-$STAMP.db'"
tar -czf "$DEST/uploads-$STAMP.tar.gz" -C "$APP_DIR/data" uploads
find "$DEST" -type f -mtime +14 -delete
