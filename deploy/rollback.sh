#!/usr/bin/env bash
# Restore one recorded release switch; database contents are intentionally preserved.
set -Eeuo pipefail
SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "$SCRIPT_DIR/common.sh"
require_root
lock_deploy
[[ $# -eq 1 ]] || fail 'Usage: rollback.sh /var/backups/wordtrail/release-<id>'
backup=$(realpath -- "$1")
[[ $backup == "$BACKUPS/release-"* && -f $backup/previous-current && -f $backup/previous-static ]] || fail 'Not a Wordtrail release backup.'
previous_current=$(cat "$backup/previous-current")
previous_static=$(cat "$backup/previous-static")
[[ $previous_current == "$RELEASES/"* && -d $previous_current ]] || fail 'No previous API release exists in this backup.'
[[ $previous_static == "$STATIC_RELEASES/"* && -d $previous_static ]] || fail 'No previous frontend exists in this backup.'
"$NODE" "$SCRIPT_DIR/verify-release.mjs" "$previous_static" --static >/dev/null
[[ -f $backup/wordtrail-api.service ]] || fail 'The previous unit file was not recorded.'
systemctl stop wordtrail-api.service
atomic_link "$previous_current" "$CURRENT"
atomic_link "$previous_static" "$STATIC"
install -m 0644 "$backup/wordtrail-api.service" "$UNIT"
systemctl daemon-reload
systemctl restart wordtrail-api.service
health_check || fail 'Previous service did not become healthy. No database restore was attempted.'
log 'Previous API and frontend restored. Database contents and proxy configuration were preserved.'
