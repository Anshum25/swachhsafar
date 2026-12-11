#!/usr/bin/env bash
# Receives a release from GitHub Actions and applies it. The ONLY command the CI key may run: installed as
# /usr/local/sbin/swachh-receive-release, reached through swachhdeploy's forced-command SSH key + sudo.
#
# stdin: tar.gz with  SHA (commit id)  web/ (built PWA)  [app.apk]
#        or, from the publish-bundle job, OTA.json + bundle.zip: an over-the-air bundle, published to the local API
# Order: one release at a time (lock) -> receive the bundle (40 min limit) -> check the commit is on main and not
#        older than the running one -> back up DB -> backend at SHA (deps if changed, restart = migrations) -> health
#        check (roll back on failure, frontend untouched) -> switch frontend -> publish APK. Builds nothing here.
set -euo pipefail
REPO=/var/www/html/swachhsafar2.0/swachhsafar
BASE=/var/www/html/swachhsafar2.0
DOWNLOADS=$BASE/downloads
GIT_KEY=/etc/swachhsafar/github_deploy_key
KEEP=5
log() { echo "[receive $(date -u +%H:%M:%S)] $*"; }

# One release at a time. Two runs of the pipeline (a re-run of an older one, say) once uploaded side by side; the one
# finishing last would have won, older or not. A second one is refused at once, before it reads its upload.
exec 9>/run/lock/swachh-receive-release.lock
flock -n 9 || { log "refused: another release is being received or applied; try again when it has finished"; exit 1; }

work=$(mktemp -d /var/tmp/swachh-release.XXXXXX)
trap 'rm -rf "$work"' EXIT
# 300 MB cap, and 40 minutes to arrive. The route from GitHub's runners loses packets and holds an upload to
# 15-30 KB/s (11 Dec 2026), so a 22 MB bundle takes 12-25 minutes. A stalled or crawling one is dropped
# (nothing applied, the work folder removed) instead of holding the lock for as long as the connection lives.
# One process reads the upload, so the time limit stops the read itself (a pipe would leave head waiting).
if ! timeout 2400 head -c 300000000 > "$work/bundle.tgz"; then
  log "refused: the bundle did not arrive within 40 minutes (slow or broken upload); nothing was changed"
  exit 1
fi
tar -xzf "$work/bundle.tgz" -C "$work" || { log "refused: the bundle is incomplete or damaged; nothing was changed"; exit 1; }
rm -f "$work/bundle.tgz"

# An over-the-air bundle (publish-bundle job). HTTPS from GitHub's runners to this server does not get through and
# Cloudflare times the upload out (11 Dec 2026), so CI sends it here with the deploy key and this makes the same two
# requests publish-bundle.mjs would have made, to the API on this machine: publish (stores it, checks the SHA-256
# again), then point the channel (phones get it). The token is the one CI holds; the API checks it as before.
# Nothing of the release above is touched.
if [[ -f "$work/OTA.json" ]]; then
  [[ -s "$work/bundle.zip" && ! -e "$work/SHA" ]] || { log "refused: an over-the-air upload needs OTA.json and bundle.zip only"; exit 1; }
  log "over-the-air bundle received: $(du -h "$work/bundle.zip" | cut -f1)"
  python3 - "$work" <<'PY'
import hashlib, json, sys, urllib.error, urllib.parse, urllib.request

work = sys.argv[1]
API = "http://127.0.0.1:8010/api/v1"
ota = json.load(open(f"{work}/OTA.json", encoding="utf-8"))
body = open(f"{work}/bundle.zip", "rb").read()
query = ota["publish"]
if hashlib.sha256(body).hexdigest() != query.get("sha256"):
    raise SystemExit("refused: bundle.zip does not match its sha256")


def post(path, data, ctype, params=None):
    url = API + path + ("?" + urllib.parse.urlencode({k: v for k, v in params.items() if v is not None}) if params else "")
    req = urllib.request.Request(url, data=data, method="POST",
                                 headers={"X-Release-Token": ota["token"], "Content-Type": ctype})
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            text = r.read()
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{path} -> HTTP {e.code} {e.read().decode(errors='replace')[:2000]}")
    return json.loads(text) if text else None


pub = post("/app/bundle", body, "application/zip", query)
print(f"published: {pub['version']}+{pub['build']} ({pub['size_bytes']} bytes)", flush=True)
channel = ota.get("channel")
if not channel:
    print(f"not released. To put it live:  POST /app/channel/stable  {{\"build\": {query['build']}}}")
    sys.exit(0)
if not channel.isalnum():
    raise SystemExit(f"refused: bad channel {channel!r}")
pointed = post(f"/app/channel/{channel}", json.dumps(ota["channel_body"]).encode(), "application/json")
print(f"channel {channel} now serves {pointed['bundle']['version']}+{pointed['bundle']['build']} "
      f"at {pointed['rollout_percent']}%", flush=True)
if pointed.get("rolled_back_from"):
    print(f"(rolled back from build {pointed['rolled_back_from']})")
PY
  log "done"
  exit 0
fi

SHA=$(tr -dc '0-9a-f' < "$work/SHA" | head -c 40)
[[ ${#SHA} -eq 40 ]] || { log "refused: bad SHA"; exit 1; }
for f in index.html serviceWorker.js manifest.webmanifest; do [[ -s "$work/web/$f" ]] || { log "refused: web/$f missing"; exit 1; }; done
log "release $SHA"

# Face models (models/, ~12 MB, the same in nearly every release): CI leaves them out of the bundle when the live
# site already has the same ones (the upload from GitHub crawls, 11 Dec 2026), and sends their checksum list,
# MODELS.sha256, either way. A model missing from the bundle comes from the release now live; every one is then
# checked against the list, before anything is changed. The list is published with the release, which is how CI
# knows what the server has: a server running an older copy of this script never publishes it, so CI sends all.
if [[ -s "$work/MODELS.sha256" ]]; then
  live_rel=$(readlink -f "$BASE/current" 2>/dev/null || true)
  sent=0 kept=0
  while read -r sum path; do
    path=${path#\*}    # "<sum> *<path>": sha256sum's binary-mode mark
    [[ "$sum" =~ ^[0-9a-f]{64}$ && "$path" =~ ^models/[A-Za-z0-9._/-]+$ && "$path" != *..* ]] || {
      log "refused: bad line in MODELS.sha256; nothing was changed"; exit 1; }
    if [[ -f "$work/web/$path" ]]; then sent=$((sent + 1))
    elif [[ -n "$live_rel" && -f "$live_rel/$path" ]]; then
      install -D -m 644 "$live_rel/$path" "$work/web/$path"; kept=$((kept + 1))
    else
      log "refused: $path is neither in the bundle nor in the live release; nothing was changed"; exit 1
    fi
  done < "$work/MODELS.sha256"
  (cd "$work/web" && sha256sum --quiet --strict -c "$work/MODELS.sha256") || {
    log "refused: face models do not match MODELS.sha256; nothing was changed"; exit 1; }
  install -m 644 "$work/MODELS.sha256" "$work/web/models/MODELS.sha256"
  log "face models checked: $sent sent, $kept kept from the live release"
fi

# 1. The commit: on main, and not older than what runs now (a re-run of an old pipeline must not roll the
# server back; the same commit again is allowed, to redeploy it). Checked before anything is changed.
cd "$REPO"
export GIT_SSH_COMMAND="ssh -i $GIT_KEY -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new"
prev=$(git rev-parse HEAD)
timeout 120 git fetch -q origin main || { log "refused: could not fetch main from GitHub"; exit 1; }
git cat-file -e "$SHA^{commit}" || { log "refused: $SHA is not on origin/main"; exit 1; }
git merge-base --is-ancestor "$SHA" origin/main || { log "refused: $SHA is not on origin/main"; exit 1; }
git merge-base --is-ancestor "$prev" "$SHA" || {
  log "refused: $SHA is not newer than ${prev:0:7}, which the server runs; nothing was changed"; exit 1; }

# 2. Database backup.
systemctl start swachhsafar-db-backup.service && log "database backed up"

# 3. Backend code at SHA.
git checkout -q -B main "$SHA"
if ! git diff --quiet "$prev" "$SHA" -- backend/pyproject.toml; then
  log "backend dependencies changed: installing"
  backend/.venv/bin/pip install -q -e backend
fi

# 4. Restart (ExecStartPre runs migrations) and health check; roll back the backend if it does not come up.
#
# `|| true` is load-bearing. Under `set -e` a unit that fails to start ends this script on this line --
# before the health check below, so the rollback never ran and the diagnostics never printed. That is
# exactly how a bad release left the API down with nothing to go on but "the control process exited".
# The restart's own result is not the signal anyway; whether /health answers is.
systemctl restart swachhsafar-api || log "systemctl restart reported failure; checking health anyway"
ok=0
for _ in $(seq 1 30); do
  curl -fsS -m 3 http://127.0.0.1:8010/health >/dev/null 2>&1 && { ok=1; break; }
  sleep 1
done
if [[ $ok -ne 1 ]]; then
  # The reason first, and in the deploy output, so whoever is reading CI can see what actually broke
  # instead of having to get onto the server for it.
  log "API did not come up at $SHA. Last 60 log lines:"
  journalctl -u swachhsafar-api -n 60 --no-pager || true
  log "rolling back backend to $prev (frontend not changed)"
  git checkout -q -B main "$prev"
  systemctl restart swachhsafar-api || true
  back=0
  for _ in $(seq 1 30); do
    curl -fsS -m 3 http://127.0.0.1:8010/health >/dev/null 2>&1 && { back=1; break; }
    sleep 1
  done
  # A rollback that does not come up either is the serious case: say so plainly rather than leaving it
  # to be inferred from a non-zero exit. A database migrated forward can do this, and it needs a human.
  if [[ $back -eq 1 ]]; then
    log "rolled back to $prev and the API is healthy again"
  else
    log "ROLLBACK ALSO UNHEALTHY: the API is DOWN at $prev. Last 60 log lines:"
    journalctl -u swachhsafar-api -n 60 --no-pager || true
  fi
  exit 1
fi
log "API healthy"

# 5. Frontend: new release directory, atomic switch, keep the newest $KEEP.
rel="$BASE/releases/$(date -u +%Y%m%dT%H%M%SZ)-${SHA:0:7}"
mkdir -p "$BASE/releases"
cp -a "$work/web" "$rel"
# A page left open across a deploy still asks for the files of the version it started with (a report tab, the
# PDF library), which only the previous release has. Carry the previous release's assets over -- file names
# carry a content hash, so nothing of the new build is overwritten (-n) -- and drop those older than 14 days,
# so the carried set cannot grow without end. The app also reloads itself if a file is still missing
# (src/pwa/staleChunk.js); this keeps that from being needed.
prev_rel=$(readlink -f "$BASE/current" 2>/dev/null || true)
if [[ -n "$prev_rel" && -d "$prev_rel/assets" && -d "$rel/assets" ]]; then
  find "$prev_rel/assets" -maxdepth 1 -type f -mtime -14 -exec cp -an -t "$rel/assets/" {} + 2>/dev/null || true
  log "kept $(find "$rel/assets" -maxdepth 1 -type f | wc -l) asset files (this build plus recent ones still open on phones)"
fi
chmod -R a+rX "$rel"
ln -sfn "$rel" "$BASE/current.new" && mv -Tf "$BASE/current.new" "$BASE/current"
ls -1dt "$BASE"/releases/*/ | tail -n +$((KEEP + 1)) | while read -r old; do
  [[ "$(readlink -f "$BASE/current")/" == "$old" ]] || rm -rf "$old"
done
log "frontend live: $rel"

# 6. Android app, when the pipeline built one. latest.json describes the published release: the /download
# page shows it, and the installed app compares its `sha` with its own build to offer an update.
if [[ -s "$work/app.apk" ]]; then
  install -d -m 755 "$DOWNLOADS"
  # An APK whose versionCode has not risen is one Android refuses to install over the release already
  # out there: it would download, fail to install, and leave the phone offering the same update for
  # ever. publish-apk.sh refuses such an APK by hand; the same rule applies to what CI sends. The web
  # release above is already live and latest.json is untouched, so what stays published is the last APK
  # that was valid.
  if [[ -s "$work/apk.json" && -f "$DOWNLOADS/latest.json" ]]; then
    new_code=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("version_code",0))' "$work/apk.json")
    old_code=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("version_code",0))' "$DOWNLOADS/latest.json")
    (( new_code > old_code )) || {
      log "refused: APK versionCode $new_code is not higher than the published $old_code; APK not published"
      exit 1
    }
  fi
  name="swachh-safar-${SHA:0:7}.apk"
  install -m 644 "$work/app.apk" "$DOWNLOADS/$name"
  ln -sfn "$name" "$DOWNLOADS/swachh-safar-latest.apk"
  SHA="$SHA" NAME="$name" META="$work/apk.json" python3 - > "$DOWNLOADS/latest.json.new" <<'PY'
import datetime, json, os, pathlib, sys
meta = {}
path = pathlib.Path(os.environ["META"])          # written by the build-apk job (scripts/describe-apk.py)
if not path.is_file():
    print("WARNING: no apk.json in the bundle: /download will show the file but not its version or checksum", file=sys.stderr)
else:
    try:
        meta = json.loads(path.read_text(encoding="utf-8-sig"))
    except ValueError as exc:
        print(f"WARNING: apk.json is not readable JSON ({exc}): publishing without the release details", file=sys.stderr)
name = os.environ["NAME"]
meta.update({
    "sha": os.environ["SHA"], "file": name,
    "url": f"/downloads/{name}", "latest_url": "/downloads/swachh-safar-latest.apk",
    "released_at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
})
print(json.dumps(meta, indent=2))
PY
  mv -f "$DOWNLOADS/latest.json.new" "$DOWNLOADS/latest.json"
  chmod 644 "$DOWNLOADS/latest.json"
  log "APK published: $name"
fi
log "done"
