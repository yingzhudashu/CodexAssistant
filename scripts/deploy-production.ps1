[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9_.@-]*$')][string]$Server,
    [Parameter(Mandatory)][ValidatePattern('^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$')][string]$PublicOrigin,
    [Parameter(Mandatory)][ValidatePattern('^/etc/nginx/[A-Za-z0-9_./-]+$')][string]$NginxConfig
)

$ErrorActionPreference = 'Stop'
# 真实部署坐标由操作者显式传入，不在源码中保存私人主机或域名。
if ($NginxConfig.Split('/') -contains '..') { throw 'Nginx config must not contain parent traversal.' }
$sshConfig = Join-Path $env:USERPROFILE '.ssh/config'
if (-not (Test-Path -LiteralPath $sshConfig)) { throw 'The configured SSH config file is missing.' }
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location $root
try {
    npm run build
    if ($LASTEXITCODE) { throw 'CodexAssistant build failed.' }
    $identity = (Get-FileHash package-lock.json -Algorithm SHA256).Hash.ToLowerInvariant().Substring(0, 12)
    $release = "{0}-{1}" -f (Get-Date).ToUniversalTime().ToString('yyyyMMddHHmmss'), $identity
    $stage = Join-Path $env:TEMP "codex-assistant-server-$release"
    $archive = Join-Path $stage 'server.tar.gz'
    New-Item -ItemType Directory -Force -Path $stage | Out-Null
    try {
        Copy-Item package.json, package-lock.json -Destination $stage
        foreach ($path in 'packages/protocol', 'apps/server', 'apps/desktop') {
            $destination = Join-Path $stage $path
            New-Item -ItemType Directory -Force -Path $destination | Out-Null
            Copy-Item (Join-Path $root "$path/package.json") -Destination $destination
        }
        Copy-Item (Join-Path $root 'packages/protocol/dist') -Destination (Join-Path $stage 'packages/protocol/dist') -Recurse
        Copy-Item (Join-Path $root 'apps/server/dist') -Destination (Join-Path $stage 'apps/server/dist') -Recurse
        tar -czf $archive -C $stage package.json package-lock.json packages apps
        if ($LASTEXITCODE) { throw 'Unable to create the server release archive.' }
        $sha256 = (Get-FileHash $archive -Algorithm SHA256).Hash.ToLowerInvariant()
        $remoteTmp = "/tmp/codex-assistant-$release"
        scp -F $sshConfig -o BatchMode=yes -o StrictHostKeyChecking=yes -- $archive "${Server}:$remoteTmp.tar.gz"
        if ($LASTEXITCODE) { throw 'Unable to upload the server archive.' }
        scp -F $sshConfig -o BatchMode=yes -o StrictHostKeyChecking=yes -- (Join-Path $root 'deploy/codex-assistant.service') "${Server}:$remoteTmp.service"
        if ($LASTEXITCODE) { throw 'Unable to upload the service unit.' }
        scp -F $sshConfig -o BatchMode=yes -o StrictHostKeyChecking=yes -- (Join-Path $root 'deploy/nginx-codex-assistant.locations.conf') "${Server}:$remoteTmp.nginx"
        if ($LASTEXITCODE) { throw 'Unable to upload CodexAssistant release files.' }
        $remote = @'
set -euo pipefail
release='__RELEASE__'
sha='__SHA256__'
tmp='__TMP__'
archive="$tmp.tar.gz"
unit="$tmp.service"
snippet="$tmp.nginx"
app=/opt/codex-assistant
target="$app/releases/$release"
current="$app/current"
state=/var/lib/codex-assistant
environment=/etc/codex-assistant/codex-assistant.env
nginx_config='__NGINX_CONFIG__'
backup="/var/backups/codex-assistant/$release"
previous="$(sudo readlink "$current" || true)"
configs_changed=0
service_touched=0
migration_required=0
migration_applied=0
sudo install -d -m 0700 "$backup"
for config in /etc/systemd/system/codex-assistant.service /etc/nginx/snippets/codex-assistant.locations.conf "$nginx_config"; do
  if sudo test -f "$config"; then sudo cp -a "$config" "$backup/$(basename "$config")"; fi
done
if sudo test -f "$state/codex-assistant.sqlite"; then
  sudo install -d -m 0700 "$backup/predeploy-raw"
  for name in codex-assistant.sqlite codex-assistant.sqlite-wal codex-assistant.sqlite-shm; do
    if sudo test -f "$state/$name"; then sudo cp -a "$state/$name" "$backup/predeploy-raw/$name"; fi
  done
  sudo python3 - "$state/codex-assistant.sqlite" "$backup/codex-assistant-predeploy.sqlite" <<'PY'
import os, sqlite3, sys
source, destination = sys.argv[1:]
with sqlite3.connect('file:' + source + '?mode=ro', uri=True) as original:
    with sqlite3.connect(destination) as snapshot:
        original.backup(snapshot)
        integrity = snapshot.execute('PRAGMA integrity_check').fetchone()[0]
        assert integrity == 'ok', integrity
        schema = snapshot.execute('PRAGMA user_version').fetchone()[0]
        counts = [snapshot.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0]
                  for table in ('tasks', 'task_events', 'trace_spans')]
os.chmod(destination, 0o600)
print('Predeploy SQLite snapshot: integrity=ok schema=%d tasks=%d events=%d spans=%d' % (schema, *counts))
PY
fi
rollback() {
  status=$?
  trap - EXIT
  if [ "$status" -ne 0 ]; then
    if [ "$migration_applied" -eq 1 ]; then
      echo "Deployment health check failed after schema migration; keeping the schema7 candidate active for recovery." >&2
      sudo systemctl restart codex-assistant.service || true
      sudo rm -f "$state/.schema-migration-test-$release.sqlite" "$state/.schema-migration-test-$release.sqlite-wal" "$state/.schema-migration-test-$release.sqlite-shm" "$archive" "$unit" "$snippet" || true
      exit "$status"
    fi
    if [ "$service_touched" -eq 1 ]; then sudo systemctl stop codex-assistant.service || true; fi
    if [ "$configs_changed" -eq 1 ]; then
      for config in /etc/systemd/system/codex-assistant.service /etc/nginx/snippets/codex-assistant.locations.conf "$nginx_config"; do
        if sudo test -f "$backup/$(basename "$config")"; then sudo cp -a "$backup/$(basename "$config")" "$config"; else sudo rm -f "$config"; fi
      done
      sudo systemctl daemon-reload
      sudo nginx -t && sudo systemctl reload nginx || true
    fi
    if [ "$service_touched" -eq 1 ]; then
      if [ -n "$previous" ]; then
        sudo ln -sfn "$previous" "$current.rollback"
        sudo mv -Tf "$current.rollback" "$current"
        sudo systemctl restart codex-assistant.service || true
      else
        sudo rm -f "$current"
      fi
    fi
    echo "Deployment failed; preserved release and recovery data at $backup" >&2
  fi
  sudo rm -f "$state/.schema-migration-test-$release.sqlite" "$state/.schema-migration-test-$release.sqlite-wal" "$state/.schema-migration-test-$release.sqlite-shm" || true
  sudo rm -f "$archive" "$unit" "$snippet" || true
  exit "$status"
}
trap rollback EXIT
sudo id codexassistant >/dev/null 2>&1 || sudo useradd --system --home-dir "$state" --create-home --shell /usr/sbin/nologin codexassistant
sudo install -d -o codexassistant -g codexassistant -m 0750 "$app/releases" "$state"
sudo install -d -o root -g root -m 0755 /srv/www/codex-assistant/downloads
sudo install -d -o root -g root -m 0750 /etc/codex-assistant
sudo test ! -e "$target"
echo "$sha  $archive" | sha256sum -c -
sudo install -d -o codexassistant -g codexassistant -m 0750 "$target"
sudo tar -xzf "$archive" -C "$target"
sudo chown -R codexassistant:codexassistant "$target"
sudo -u codexassistant -- env PATH=/opt/node-v22.23.2-linux-x64/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin NPM_CONFIG_CACHE="$state/npm-cache" /opt/node-v22.23.2-linux-x64/bin/npm ci --omit=dev --ignore-scripts --no-audit --no-fund --workspace=@codex-assistant/server --prefix "$target"
# Refuse incompatible state before changing service/configuration. Never move user data or create an empty replacement.
expected_schema="$(sudo sed -n 's/^const SCHEMA_VERSION = \([0-9]*\);/\1/p' "$target/apps/server/dist/database.js")"
test -n "$expected_schema"
if sudo test -f "$state/codex-assistant.sqlite"; then
  existing_state="$(sudo python3 - "$state/codex-assistant.sqlite" "$expected_schema" <<'PY'
import sqlite3, sys
path, expected = sys.argv[1:]
with sqlite3.connect('file:' + path + '?mode=ro', uri=True) as connection:
    tables = [row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
    schema = connection.execute('PRAGMA user_version').fetchone()[0]
    if schema == 6 and tables == ['devices', 'task_events', 'tasks', 'trace_spans'] and expected == '7':
        print('MIGRATE_V6_TO_V7')
    elif str(schema) == expected and tables == ['devices', 'record_archive', 'record_archive_events', 'record_suppressions', 'task_events', 'tasks', 'trace_spans']:
        print('CURRENT')
    else:
        raise SystemExit('SCHEMA_MISMATCH: existing database tables preserved; deployment stopped')
PY
)"
  if [ "$existing_state" = "MIGRATE_V6_TO_V7" ]; then
    migration_required=1
    # 在切换服务前对一致性快照执行同一前向迁移；生产文件只会在后续服务启动时变更。
    sudo install -o codexassistant -g codexassistant -m 0600 "$backup/codex-assistant-predeploy.sqlite" "$state/.schema-migration-test-$release.sqlite"
    sudo -u codexassistant -- env NODE_ENV=production NODE_OPTIONS=--max-old-space-size=192 /opt/node-v22.23.2-linux-x64/bin/node --input-type=module -e 'const { TaskDatabase } = await import(process.argv[1]); const db = new TaskDatabase(process.argv[2]); db.close();' "$target/apps/server/dist/database.js" "$state/.schema-migration-test-$release.sqlite"
    sudo python3 - "$state/.schema-migration-test-$release.sqlite" <<'PY'
import sqlite3, sys
path = sys.argv[1]
with sqlite3.connect('file:' + path + '?mode=ro', uri=True) as connection:
    assert connection.execute('PRAGMA user_version').fetchone()[0] == 7
    tables = [row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
    assert tables == ['devices', 'record_archive', 'record_archive_events', 'record_suppressions', 'task_events', 'tasks', 'trace_spans'], tables
    assert connection.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
print('Schema6 to schema7 migration rehearsal: integrity=ok schema=7')
PY
    sudo rm -f "$state/.schema-migration-test-$release.sqlite" "$state/.schema-migration-test-$release.sqlite-wal" "$state/.schema-migration-test-$release.sqlite-shm"
  fi
fi
if ! sudo test -f "$environment"; then
  token="$(/opt/node-v22.23.2-linux-x64/bin/node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')"
  sudo sh -c "printf '%s\n' 'CODEX_ASSISTANT_ACCESS_TOKEN=$token' > '$environment'"
  sudo chmod 0600 "$environment"
fi
configs_changed=1
sudo install -o root -g root -m 0644 "$unit" /etc/systemd/system/codex-assistant.service
sudo install -o root -g root -m 0644 "$snippet" /etc/nginx/snippets/codex-assistant.locations.conf
if ! grep -Fqx '    include /etc/nginx/snippets/codex-assistant.locations.conf;' "$nginx_config"; then
  sudo python3 - "$nginx_config" <<'PY'
from pathlib import Path
import sys
path = Path(sys.argv[1])
source = path.read_text(encoding="utf-8")
needle = "    location ^~ /assets/ {"
include = "    include /etc/nginx/snippets/codex-assistant.locations.conf;\n\n"
if source.count(needle) != 1:
    raise SystemExit("Unable to identify the HTTPS server block; configure the include explicitly")
path.write_text(source.replace(needle, include + needle, 1), encoding="utf-8")
PY
fi
sudo nginx -t
service_touched=1
sudo ln -sfn "$target" "$current.next"
sudo mv -Tf "$current.next" "$current"
sudo systemctl daemon-reload
sudo systemctl enable codex-assistant.service
sudo systemctl restart codex-assistant.service
if [ "$migration_required" -eq 1 ]; then migration_applied=1; fi
health_ok=0
for _ in $(seq 1 120); do
  if curl --connect-timeout 2 --max-time 5 -fsS http://127.0.0.1:3240/codex-assistant/health 2>/dev/null | python3 -c 'import json,sys; raise SystemExit(0 if json.load(sys.stdin).get("protocolVersion") == "codex-assistant.v4" else 1)' 2>/dev/null; then
    health_ok=1
    break
  fi
  sleep 1
done
if [ "$health_ok" -ne 1 ]; then
  echo 'Local health check did not reach protocol v4 within 120 seconds.' >&2
  sudo systemctl --no-pager --full status codex-assistant.service >&2 || true
  sudo journalctl -u codex-assistant.service -n 80 --no-pager >&2 || true
  exit 1
fi
sudo systemctl reload nginx
curl --connect-timeout 5 --max-time 20 -fsS '__PUBLIC_ORIGIN__/codex-assistant/health' | python3 -c 'import json,sys; assert json.load(sys.stdin).get("protocolVersion") == "codex-assistant.v4"'
# Keep every prior immutable release available for rollback; clean these only through a separately reviewed operation.
sudo rm -f "$archive" "$unit" "$snippet"
echo "CodexAssistant production release active: $release"
echo "RecoveryBackup=$backup"
'@
        $remote = $remote.Replace('__RELEASE__', $release).Replace('__SHA256__', $sha256).Replace('__TMP__', $remoteTmp).Replace('__PUBLIC_ORIGIN__', $PublicOrigin).Replace('__NGINX_CONFIG__', $NginxConfig)
        $remote | ssh -F $sshConfig -o BatchMode=yes -o StrictHostKeyChecking=yes $Server "tr -d '\r' | bash -s"
        if ($LASTEXITCODE) { throw 'CodexAssistant production deployment failed.' }
        Write-Output "ProductionRelease=$release`nArchiveSha256=$sha256"
    } finally {
        Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    }
} finally { Pop-Location }
