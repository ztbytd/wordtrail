#!/usr/bin/env bash
set -Eeuo pipefail
SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "$SCRIPT_DIR/common.sh"
require_root
lock_deploy
mode=backup
verify=()
directory=""
while (($#)); do
  case "$1" in
    --verify) verify=(--verify); shift ;;
    --verify-existing) mode=verify; directory=${2:?Provide a backup directory}; shift 2 ;;
    --directory) directory=${2:?Provide a backup directory}; shift 2 ;;
    *) fail 'Usage: backup.sh [--verify] [--directory /var/backups/wordtrail/<id>] | --verify-existing <directory>' ;;
  esac
done
directory=${directory:-$BACKUPS/manual-$(date -u +%Y%m%dT%H%M%SZ)-$$}
"$NODE" --env-file="$ENV_FILE" "$SCRIPT_DIR/database.mjs" "$mode" "$directory" "${verify[@]}"
