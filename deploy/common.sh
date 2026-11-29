#!/usr/bin/env bash
# Shared production paths: deliberately independent from every existing app.
set -Eeuo pipefail
umask 077
ROOT=/opt/wordtrail
RELEASES=$ROOT/releases
CURRENT=$ROOT/current
STATIC_RELEASES=/var/www/wordtrail-release
STATIC=/var/www/wordtrail
BACKUPS=/var/backups/wordtrail
ENV_FILE=/etc/wordtrail/wordtrail.env
NODE=$ROOT/runtime/node/bin/node
UNIT=/etc/systemd/system/wordtrail-api.service
METRICS_SERVICE=/etc/systemd/system/wordtrail-metrics.service
METRICS_TIMER=/etc/systemd/system/wordtrail-metrics.timer
HEALTH=http://127.0.0.1:3101/wordtrail/api/health

fail() { printf 'Wordtrail: %s\n' "$*" >&2; exit 1; }
log() { printf 'Wordtrail: %s\n' "$*"; }
require_root() {
  [[ $EUID -eq 0 ]] || fail 'Run as root.'
  [[ -x $NODE ]] || fail 'Independent Node runtime is missing.'
  [[ $($NODE -p 'Number(process.versions.node.split(".")[0])') -ge 24 ]] || fail 'Node 24+ is required.'
  [[ -f $ENV_FILE && ! -L $ENV_FILE ]] || fail 'Private environment file is missing or is a symlink.'
  [[ $(stat -c '%u:%a' "$ENV_FILE") == 0:600 ]] || fail 'Environment file must be root-owned with mode 0600.'
  id wordtrail >/dev/null 2>&1 || fail 'The independent wordtrail system user is missing.'
  for command in curl flock systemctl runuser psql pg_dump pg_restore; do command -v "$command" >/dev/null || fail "Missing command: $command"; done
  [[ $(pg_dump --version) =~ PostgreSQL\)\ 16\. ]] || fail 'PostgreSQL 16 client tools are required.'
}
lock_deploy() {
  install -d -m 0755 "$ROOT" "$RELEASES" "$STATIC_RELEASES"
  install -d -m 0700 "$BACKUPS"
  exec 9>"$ROOT/deploy.lock"
  flock -n 9 || fail 'Another Wordtrail deployment or backup is running.'
}
atomic_link() {
  local target=$1 link=$2 temporary="${2}.next.$$"
  [[ ! -e $link || -L $link ]] || fail "Refusing to replace a real directory/file: $link"
  rm -f -- "$temporary"
  ln -s -- "$target" "$temporary"
  mv -Tf -- "$temporary" "$link"
}
health_check() {
  local attempt payload
  for attempt in {1..20}; do
    if payload=$(curl --silent --fail --max-time 2 "$HEALTH" 2>/dev/null) &&
      printf '%s' "$payload" | "$NODE" --input-type=module -e 'let s="";for await(const x of process.stdin)s+=x;const j=JSON.parse(s);if(j.ok!==true)process.exit(1)' 2>/dev/null; then return 0; fi
    sleep 1
  done
  return 1
}
