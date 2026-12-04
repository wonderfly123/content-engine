#!/usr/bin/env bash
# A Nekter media drive: a private media bucket (or one folder of it) mounted READ-ONLY on this Mac under /Users/Shared/Nekter Media/<name>,
# so footage opens straight from the library without downloading. macOS only. Any number of drives, each with its own name.
#
#   media-drive.sh status <name>                                    one line: mounted | not mounted | not set up | rclone missing
#   media-drive.sh setup <name> <endpoint> <bucket> <prefix>        the PERSON runs this in their own Terminal (it asks for the key); never Claude
#   media-drive.sh mount <name>                                     mount in the foreground (the login agent runs this)
#   media-drive.sh unmount <name>                                   unmount and stop the login agent
#   media-drive.sh remove <name>                                    unmount, delete the login agent, the stored key and the saved settings
#
# The key lives only in the macOS login Keychain. It is never in the LaunchAgent, in a command line (so not in `ps`), in a log or in
# shell history: `setup` reads it with no echo and hands it to `security` on its standard input, and `mount` reads it back from the
# Keychain and gives it to rclone through environment variables only. Nothing here deletes anything under the mount point.
set -euo pipefail

NAME_RE='^[a-z0-9][a-z0-9-]{0,40}$'
ENDPOINT_RE='^https://[0-9a-f]{32}\.r2\.cloudflarestorage\.com$'
BUCKET_RE='^[a-z0-9][a-z0-9-]{1,62}$'
PREFIX_RE='^[A-Za-z0-9][A-Za-z0-9/_.-]{0,200}$'
KEY_RE='^[A-Za-z0-9+/=_.-]{8,200}$'
TOKEN_RE='^[A-Za-z0-9+/=_.-]{8,4000}$'
KC_ID_ACCOUNT="access_key_id"
KC_SECRET_ACCOUNT="secret_access_key"
KC_TOKEN_ACCOUNT="session_token"

usage() {
  cat >&2 <<'EOF'
Usage: media-drive.sh <command> <name> [...]
  status <name>                                   say whether the media drive is mounted
  setup <name> <endpoint> <bucket> <prefix>       (you run this in Terminal) store the key and start the drive at every login
  mount <name>                                    mount now, in the foreground (the login agent runs this)
  unmount <name>                                  unmount the drive and stop the login agent
  remove <name>                                   unmount, delete the login agent, the stored key and the saved settings
<name> is lowercase letters, digits and hyphens. <prefix> is the folder inside the bucket to mount.
EOF
}

die() {
  printf '%s\n' "$*" >&2
  exit 1
}

# Everything below that depends on the drive's name is set here, once the name has been checked.
init_name() {
  [[ "${1:-}" =~ $NAME_RE ]] || die "The drive name is not valid (lowercase letters, digits and hyphens, starting with a letter or digit, at most 41 characters)."
  NAME="$1"
  MOUNT_POINT="/Users/Shared/Nekter Media/$NAME"
  LABEL="io.nekter.media-drive.$NAME"
  PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
  CONF="$HOME/.config/nekter/media-drive-$NAME.conf"
  LOG="$HOME/Library/Logs/nekter-media-drive-$NAME.log"
  KC_SERVICE="nekter-media-drive-$NAME"
}

# True when the macOS mount table lists the mount point (decided from `mount`, not from the folder existing).
is_attached() {
  local table
  table=$(/sbin/mount) || return 1
  grep -qF -- " on $MOUNT_POINT (" <<<"$table"
}

# True when the root of the drive can be listed (15 seconds at most, so a stuck mount cannot hang the check).
can_list() {
  if command -v perl >/dev/null 2>&1; then
    perl -e 'alarm 15; exec @ARGV' ls -- "$MOUNT_POINT" >/dev/null 2>&1
  else
    ls -- "$MOUNT_POINT" >/dev/null 2>&1
  fi
}

is_mounted() { is_attached && can_list; }

has_key() {
  # No -w / -g: this only asks whether the item exists and never prints it.
  security find-generic-password -s "$KC_SERVICE" -a "$KC_ID_ACCOUNT" >/dev/null 2>&1 &&
    security find-generic-password -s "$KC_SERVICE" -a "$KC_SECRET_ACCOUNT" >/dev/null 2>&1
}

has_token() {
  security find-generic-password -s "$KC_SERVICE" -a "$KC_TOKEN_ACCOUNT" >/dev/null 2>&1
}

# True when the prefix is safe to use as a folder inside the bucket: right characters, no empty or ".." segment.
prefix_ok() {
  local p="$1"
  [[ "$p" =~ $PREFIX_RE ]] || return 1
  case "$p" in
    *//* | .. | ../* | */.. | */../*) return 1 ;;
  esac
  return 0
}

# A saved, non-secret setting ("endpoint", "bucket" or "prefix"), re-validated on every read.
conf_get() {
  local name="$1" line value
  [ -f "$CONF" ] || return 1
  line=$(grep -E "^${name}=" "$CONF" | head -n 1) || return 1
  value="${line#*=}"
  case "$name" in
    endpoint) [[ "$value" =~ $ENDPOINT_RE ]] || return 1 ;;
    bucket) [[ "$value" =~ $BUCKET_RE ]] || return 1 ;;
    prefix) prefix_ok "$value" || return 1 ;;
    *) return 1 ;;
  esac
  printf '%s' "$value"
}

need_valid_args() {
  [[ "${1:-}" =~ $ENDPOINT_RE ]] || die "The endpoint is not a Cloudflare R2 address (https://<32 hex characters>.r2.cloudflarestorage.com). Ask the owner to copy the command again."
  [[ "${2:-}" =~ $BUCKET_RE ]] || die "The bucket name is not valid (lowercase letters, digits and hyphens). Ask the owner to copy the command again."
  prefix_ok "${3:-}" || die "The folder inside the bucket is not valid (letters, digits and / _ . - only, no .. and no //). Ask the owner to copy the command again."
}

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

cmd_status() {
  if ! command -v rclone >/dev/null 2>&1; then
    echo "rclone missing"
    exit 3
  fi
  if is_mounted; then
    echo "mounted"
    exit 0
  fi
  # Not usable. A drive that is attached but does not answer is "not mounted", with the reason on stderr only.
  if is_attached; then
    echo "The drive is attached but does not answer a listing. Check the internet connection, or run: media-drive.sh unmount $NAME" >&2
  fi
  if ! has_key || ! conf_get endpoint >/dev/null || ! conf_get bucket >/dev/null || ! conf_get prefix >/dev/null; then
    echo "not set up"
    exit 2
  fi
  echo "not mounted"
  exit 1
}

cmd_mount() {
  command -v rclone >/dev/null 2>&1 || die "rclone is not installed (brew install rclone)."
  local endpoint bucket prefix key_id secret token="" setup_hint
  setup_hint="Run: media-drive.sh setup $NAME <endpoint> <bucket> <prefix>"
  endpoint=$(conf_get endpoint) || die "The drive is not set up (no saved settings). $setup_hint"
  bucket=$(conf_get bucket) || die "The drive is not set up (no saved settings). $setup_hint"
  prefix=$(conf_get prefix) || die "The drive is not set up (no saved settings). $setup_hint"
  mkdir -p "$HOME/Library/Logs"
  if is_mounted; then
    echo "$(date '+%Y-%m-%d %H:%M:%S') media-drive: already mounted, nothing to do" >>"$LOG"
    exit 0
  fi
  key_id=$(security find-generic-password -s "$KC_SERVICE" -a "$KC_ID_ACCOUNT" -w 2>/dev/null) || die "No stored key. Run setup again for this drive."
  secret=$(security find-generic-password -s "$KC_SERVICE" -a "$KC_SECRET_ACCOUNT" -w 2>/dev/null) || die "No stored key. Run setup again for this drive."
  if has_token; then
    token=$(security find-generic-password -s "$KC_SERVICE" -a "$KC_TOKEN_ACCOUNT" -w 2>/dev/null) || token=""
  fi
  # The remote "nektermedia" exists only in these variables; the key never goes on a command line.
  export RCLONE_CONFIG_NEKTERMEDIA_TYPE=s3
  export RCLONE_CONFIG_NEKTERMEDIA_PROVIDER=Cloudflare
  export RCLONE_CONFIG_NEKTERMEDIA_ACCESS_KEY_ID="$key_id"
  export RCLONE_CONFIG_NEKTERMEDIA_SECRET_ACCESS_KEY="$secret"
  export RCLONE_CONFIG_NEKTERMEDIA_ENDPOINT="$endpoint"
  if [ -n "$token" ]; then
    export RCLONE_CONFIG_NEKTERMEDIA_SESSION_TOKEN="$token"
  fi
  unset key_id secret token
  mkdir -p "$MOUNT_POINT"

  # Check the key before mounting. A rejected key must not restart in a loop (the login agent restarts only a failed exit), so it
  # exits 0 after saying so; a network problem exits non-zero and launchd retries it, no more than once a minute (ThrottleInterval).
  local probe
  if ! probe=$(rclone lsf --max-depth 1 "nektermedia:$bucket/$prefix" 2>&1); then
    if grep -qiE 'AccessDenied|InvalidAccessKeyId|SignatureDoesNotMatch|Unauthorized|ExpiredToken|403' <<<"$probe"; then
      echo "$(date '+%Y-%m-%d %H:%M:%S') media-drive: credentials rejected (wrong, expired or revoked key). Run setup again." >>"$LOG"
      exit 0
    fi
    echo "$(date '+%Y-%m-%d %H:%M:%S') media-drive: could not reach the bucket (will retry)" >>"$LOG"
    exit 1
  fi

  # --umask 077: the mount sits under /Users/Shared, so files are owner-only;
  # another account on this Mac cannot read the library through it.
  exec rclone nfsmount "nektermedia:$bucket/$prefix" "$MOUNT_POINT" \
    --read-only \
    --umask 077 \
    --vfs-cache-mode full \
    --vfs-cache-max-size 20G \
    --dir-cache-time 1h \
    --volname "Nekter Media $NAME" \
    --log-file "$LOG" \
    --log-level NOTICE
}

write_plist() {
  local script_path="$1" tmp
  mkdir -p "$HOME/Library/LaunchAgents"
  tmp="$PLIST.tmp"
  cat >"$tmp" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$(xml_escape "$script_path")</string>
    <string>mount</string>
    <string>$NAME</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>60</integer>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$LOG")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$LOG")</string>
</dict>
</plist>
EOF
  chmod 644 "$tmp"
  mv "$tmp" "$PLIST"
}

agent_loaded() { launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; }

stop_agent() {
  if agent_loaded; then
    launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
  fi
}

cmd_setup() {
  local endpoint="${1:-}" bucket="${2:-}" prefix="${3:-}"
  need_valid_args "$endpoint" "$bucket" "$prefix"
  prefix="${prefix%/}"
  [ -t 0 ] || die "setup asks for the key, so the person has to run it themselves in their own Terminal window (it cannot run from Claude). Open Terminal and run the same command there."
  command -v rclone >/dev/null 2>&1 || die "rclone is not installed. Install it with: brew install rclone   then run this again. (Setup does not install it.)"

  local key_id secret token
  printf 'Nekter media drive "%s": paste the R2 key you were given. Nothing you type is shown.\n' "$NAME" >&2
  read -r -s -p "Access Key ID: " key_id
  printf '\n' >&2
  read -r -s -p "Secret Access Key: " secret
  printf '\n' >&2
  read -r -s -p "Session token (press Return if you were not given one): " token
  printf '\n' >&2
  [[ "$key_id" =~ $KEY_RE ]] || die "That Access Key ID does not look right (letters and digits only, no spaces). Nothing was saved."
  [[ "$secret" =~ $KEY_RE ]] || die "That Secret Access Key does not look right (letters and digits only, no spaces). Nothing was saved."
  if [ -n "$token" ]; then
    [[ "$token" =~ $TOKEN_RE ]] || die "That session token does not look right (letters, digits and + / = _ . - only, no spaces). Nothing was saved."
  fi

  mkdir -p "$(dirname "$CONF")" "$HOME/Library/Logs"
  chmod 700 "$(dirname "$CONF")"
  printf 'endpoint=%s\nbucket=%s\nprefix=%s\n' "$endpoint" "$bucket" "$prefix" >"$CONF"
  chmod 600 "$CONF"

  # `security -i` reads its commands from standard input, so the key is in neither a command line nor the shell history (printf is a builtin).
  printf 'add-generic-password -U -s %s -a %s -T /usr/bin/security -w %s\n' "$KC_SERVICE" "$KC_ID_ACCOUNT" "$key_id" | security -i >/dev/null 2>&1 ||
    die "Could not save the key in the Keychain."
  printf 'add-generic-password -U -s %s -a %s -T /usr/bin/security -w %s\n' "$KC_SERVICE" "$KC_SECRET_ACCOUNT" "$secret" | security -i >/dev/null 2>&1 ||
    die "Could not save the key in the Keychain."
  if [ -n "$token" ]; then
    printf 'add-generic-password -U -s %s -a %s -T /usr/bin/security -w %s\n' "$KC_SERVICE" "$KC_TOKEN_ACCOUNT" "$token" | security -i >/dev/null 2>&1 ||
      die "Could not save the session token in the Keychain."
  else
    # A key without a token replaces one that had a token: drop the old token so the two never get mixed.
    security delete-generic-password -s "$KC_SERVICE" -a "$KC_TOKEN_ACCOUNT" >/dev/null 2>&1 || true
  fi
  unset key_id secret token
  has_key || die "The key did not reach the Keychain. Nothing is set up."

  local here script_path
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  script_path="$here/$(basename "${BASH_SOURCE[0]}")"
  write_plist "$script_path"

  stop_agent
  local lines_before=0
  [ -f "$LOG" ] && lines_before=$(wc -l <"$LOG")
  launchctl bootstrap "gui/$(id -u)" "$PLIST" || die "Could not start the login agent ($PLIST)."

  local i
  for i in $(seq 1 30); do
    if is_mounted; then
      echo "mounted"
      return 0
    fi
    sleep 1
  done
  if [ -f "$LOG" ] && tail -n +"$((lines_before + 1))" "$LOG" | grep -q 'credentials rejected'; then
    echo "not mounted: Cloudflare rejected that key. Check it with the owner and run setup again."
  elif [ -f "$LOG" ] && tail -n +"$((lines_before + 1))" "$LOG" | grep -q 'could not reach'; then
    echo "not mounted: could not reach Cloudflare. Check the internet connection; the drive will keep trying at a minute's pace."
  else
    echo "not mounted: it did not appear within 30 seconds. See ~/Library/Logs/nekter-media-drive-$NAME.log, or run: media-drive.sh status $NAME"
  fi
  return 1
}

cmd_unmount() {
  stop_agent
  if is_attached; then
    diskutil unmount "$MOUNT_POINT" >/dev/null 2>&1 || umount "$MOUNT_POINT" >/dev/null 2>&1 || true
  fi
  if is_attached; then
    die "The drive is still in use, so it was not unmounted. Close the apps and clips that have files open from it, then run this again."
  fi
  # Only an empty, unmounted folder is removed (rmdir refuses anything else); nothing under the mount point is ever deleted.
  [ -d "$MOUNT_POINT" ] && rmdir "$MOUNT_POINT" 2>/dev/null || true
  echo "unmounted"
}

cmd_remove() {
  cmd_unmount
  rm -f -- "$PLIST"
  security delete-generic-password -s "$KC_SERVICE" -a "$KC_ID_ACCOUNT" >/dev/null 2>&1 || true
  security delete-generic-password -s "$KC_SERVICE" -a "$KC_SECRET_ACCOUNT" >/dev/null 2>&1 || true
  security delete-generic-password -s "$KC_SERVICE" -a "$KC_TOKEN_ACCOUNT" >/dev/null 2>&1 || true
  rm -f -- "$CONF"
  rmdir "$(dirname "$CONF")" 2>/dev/null || true
  echo "removed"
}

case "${1:-}" in
  status | setup | mount | unmount | remove)
    command="$1"
    init_name "${2:-}"
    case "$command" in
      status) cmd_status ;;
      setup) cmd_setup "${3:-}" "${4:-}" "${5:-}" ;;
      mount) cmd_mount ;;
      unmount) cmd_unmount ;;
      remove) cmd_remove ;;
    esac
    ;;
  *)
    usage
    exit 64
    ;;
esac
