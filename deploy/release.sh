#!/usr/bin/env bash
# Deploy an already verified/unpacked release. Never edits Caddy, Nginx, or /quiz.
set -Eeuo pipefail
SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "$SCRIPT_DIR/common.sh"
require_root
lock_deploy
[[ $# -ge 1 ]] || fail 'Usage: release.sh <unpacked-release> [--migrate] [--frontend-only]'
source_dir=$(realpath -- "$1"); shift
migrate=false
frontend_only=false
while (($#)); do
  case "$1" in
    --migrate) migrate=true ;;
    --frontend-only) frontend_only=true ;;
    *) fail 'Unknown release option.' ;;
  esac
  shift
done
[[ ! ($migrate == true && $frontend_only == true) ]] || fail 'Frontend-only releases cannot migrate.'
"$NODE" "$SCRIPT_DIR/verify-release.mjs" "$source_dir"
sha=$(tr -d '\r\n' < "$source_dir/RELEASE")
[[ $sha =~ ^[a-f0-9]{40}$ ]] || fail 'Invalid release commit.'
release=$RELEASES/$sha
static_release=$STATIC_RELEASES/$sha
[[ ! -e $release && ! -L $release ]] || fail 'This release already exists; use a new commit rather than overwriting an immutable release.'
[[ ! -e $CURRENT || -L $CURRENT ]] || fail 'current must be a symbolic link.'
[[ ! -e $STATIC || -L $STATIC ]] || fail 'The static root must be a symbolic link.'
old_current=""
old_static=""
if [[ -L $CURRENT ]]; then old_current=$(readlink -f -- "$CURRENT"); [[ -d $old_current ]] || fail 'current has a missing target.'; fi
if [[ -L $STATIC ]]; then old_static=$(readlink -f -- "$STATIC"); [[ -d $old_static ]] || fail 'Static root has a missing target.'; fi
[[ -z $old_current || $old_current == "$RELEASES/"* ]] || fail 'current points outside the independent release directory.'
[[ -z $old_static || $old_static == "$STATIC_RELEASES/"* ]] || fail 'Static root points outside the independent release directory.'
if [[ $frontend_only == true ]]; then
  [[ -n $old_current && -f $old_current/RELEASE-SHA256SUMS ]] || fail 'Frontend-only requires an existing native release.'
  # Catalog and shared validation are part of the API contract, not frontend-only files.
  diff -u <(awk '$2 ~ /^(server\/|shared\/|content\/|postgres\/|package(-lock)?\.json$)/' "$old_current/RELEASE-SHA256SUMS") \
          <(awk '$2 ~ /^(server\/|shared\/|content\/|postgres\/|package(-lock)?\.json$)/' "$source_dir/RELEASE-SHA256SUMS") >/dev/null || fail 'Backend/catalog changed; perform a full release.'
  health_check || fail 'The current API is not healthy.'
elif [[ $migrate == false ]]; then
  [[ -n $old_current ]] || fail 'First deployment requires --migrate.'
  diff -qr "$old_current/postgres" "$source_dir/postgres" >/dev/null || fail 'Migration files changed; review compatibility and deploy with --migrate.'
fi

stamp=$(date -u +%Y%m%dT%H%M%SZ)
backup=$BACKUPS/release-$stamp-${sha:0:12}-$$
install -d -m 0700 "$backup" "$backup/proxy"
printf '%s\n' "$old_current" > "$backup/previous-current"
printf '%s\n' "$old_static" > "$backup/previous-static"
printf '%s\n' "$sha" > "$backup/new-release"
[[ ! -f $UNIT ]] || cp -a -- "$UNIT" "$backup/wordtrail-api.service"
[[ ! -f $METRICS_SERVICE ]] || cp -a -- "$METRICS_SERVICE" "$backup/wordtrail-metrics.service"
[[ ! -f $METRICS_TIMER ]] || cp -a -- "$METRICS_TIMER" "$backup/wordtrail-metrics.timer"
[[ ! -d /etc/caddy ]] || cp -a -- /etc/caddy "$backup/proxy/caddy"
[[ ! -d /etc/nginx ]] || cp -a -- /etc/nginx "$backup/proxy/nginx"
if [[ -n $old_static ]]; then tar -czf "$backup/frontend.tar.gz" -C "$old_static" .; fi

stage=$RELEASES/.stage-$sha-$$
static_stage=$STATIC_RELEASES/.stage-$sha-$$
changed=false
was_active=false
was_enabled=false
systemctl is-active --quiet wordtrail-api.service && was_active=true || true
systemctl is-enabled --quiet wordtrail-api.service && was_enabled=true || true
timer_was_enabled=false
systemctl is-enabled --quiet wordtrail-metrics.timer 2>/dev/null && timer_was_enabled=true || true
rollback() {
  local status=$?
  trap - EXIT INT TERM
  if [[ $status -ne 0 && $changed == true ]]; then
    log 'Health or switch failed; restoring the previous service and frontend links.'
    if [[ -n $old_static ]]; then atomic_link "$old_static" "$STATIC"; else rm -f -- "$STATIC"; fi
    if [[ $frontend_only == false ]]; then
      systemctl stop wordtrail-api.service >/dev/null 2>&1 || true
      if [[ -n $old_current ]]; then atomic_link "$old_current" "$CURRENT"; else rm -f -- "$CURRENT"; fi
      if [[ -f $backup/wordtrail-api.service ]]; then cp -a -- "$backup/wordtrail-api.service" "$UNIT"; else rm -f -- "$UNIT"; fi
      systemctl stop wordtrail-metrics.timer >/dev/null 2>&1 || true
      if [[ -f $backup/wordtrail-metrics.service ]]; then cp -a -- "$backup/wordtrail-metrics.service" "$METRICS_SERVICE"; else rm -f -- "$METRICS_SERVICE"; fi
      if [[ -f $backup/wordtrail-metrics.timer ]]; then cp -a -- "$backup/wordtrail-metrics.timer" "$METRICS_TIMER"; else rm -f -- "$METRICS_TIMER"; fi
      systemctl daemon-reload || true
      if [[ $was_enabled == true ]]; then systemctl enable wordtrail-api.service >/dev/null 2>&1 || true; else systemctl disable wordtrail-api.service >/dev/null 2>&1 || true; fi
      if [[ $timer_was_enabled == true ]]; then systemctl enable --now wordtrail-metrics.timer >/dev/null 2>&1 || true; else systemctl disable wordtrail-metrics.timer >/dev/null 2>&1 || true; fi
      if [[ $was_active == true ]]; then systemctl start wordtrail-api.service && health_check || log 'Previous API did not become healthy; inspect the service journal.'; fi
    fi
    log "Rollback preserved database writes. Pre-change database backup: $backup"
  fi
  # Only these exact staging paths are disposable; published releases and backups stay.
  [[ ! -d $stage ]] || rm -rf -- "$stage"
  [[ ! -d $static_stage ]] || rm -rf -- "$static_stage"
  exit "$status"
}
trap rollback EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

install -d -m 0755 "$stage"
cp -a -- "$source_dir/." "$stage/"
"$NODE" "$stage/deploy/verify-release.mjs" "$stage" >/dev/null
export PATH="$ROOT/runtime/node/bin:$PATH"
(cd "$stage" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund) >"$backup/npm-install.log" 2>&1 || fail 'Dependency installation failed; inspect the private release log.'
# Root owns all deployed code; the daemon only reads it.
chown -R root:wordtrail "$stage"
find "$stage" -type d -exec chmod 0755 {} +
find "$stage" -type f -exec chmod 0644 {} +
log 'Backing up and restoring the independent database in an isolated test database.'
"$NODE" --env-file="$ENV_FILE" "$stage/deploy/database.mjs" backup "$backup" --verify
if [[ $migrate == true ]]; then
  # Only reviewed, transactional, backward-compatible migrations belong here.
  (cd "$stage" && "$NODE" --env-file="$ENV_FILE" server/postgres.mjs migrate) >"$backup/migrate.log" 2>&1 || fail 'Migration failed; live links were not changed. Inspect the private migration log.'
fi
mv -- "$stage" "$release"
[[ ! -e $static_release && ! -L $static_release ]] || fail 'Static release already exists.'
install -d -m 0755 "$static_stage"
cp -a -- "$release/dist/public/." "$static_stage/"
"$NODE" "$release/deploy/verify-release.mjs" "$static_stage" --static >/dev/null
chown -R root:root "$static_stage"
find "$static_stage" -type d -exec chmod 0755 {} +
find "$static_stage" -type f -exec chmod 0644 {} +
mv -- "$static_stage" "$static_release"

changed=true
if [[ $frontend_only == false ]]; then
  install -m 0644 "$release/deploy/wordtrail-api.service" "$UNIT"
  atomic_link "$release" "$CURRENT"
  systemctl daemon-reload
  systemctl restart wordtrail-api.service
  health_check || fail 'New API failed its database-backed health check.'
fi
atomic_link "$static_release" "$STATIC"
health_check || fail 'API failed after the frontend switch.'
if [[ $frontend_only == false ]]; then
  systemctl enable wordtrail-api.service >/dev/null
  # Daily metrics job (T22): installed only after the API is healthy; rollback restores or removes it.
  install -m 0644 "$release/deploy/wordtrail-metrics.service" "$METRICS_SERVICE"
  install -m 0644 "$release/deploy/wordtrail-metrics.timer" "$METRICS_TIMER"
  systemctl daemon-reload
  systemctl enable --now wordtrail-metrics.timer >/dev/null
fi
printf '%s\n' "$release" > "$backup/published-release"
changed=false
log "Published $sha (frontend-only=$frontend_only). Backup: $backup"
log 'Proxy configuration was not changed. Review and run deploy/configure-proxy.py separately for first publication.'
