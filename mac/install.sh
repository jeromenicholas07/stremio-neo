#!/bin/bash
# Stremio Neo installer for macOS. Paste this into Terminal:
#
#   curl -fsSL https://raw.githubusercontent.com/jeromenicholas07/stremio-neo/main/mac/install.sh | bash
#
# Why a Terminal command: Stremio Neo isn't notarised by Apple, so macOS blocks
# it when it comes from a browser download. Files fetched with curl aren't
# flagged as downloaded, so the app opens normally. The app itself is a short
# shell script (mac/StremioNeo in this repository) that opens the official
# Stremio app with the Neo interface.
set -euo pipefail

ZIP_URL="${STREMIO_NEO_ZIP_URL:-https://github.com/jeromenicholas07/stremio-neo/releases/latest/download/StremioNeo-mac.zip}"
APP_NAME="Stremio Neo.app"

say() { printf '%s\n' "$*"; }
fail() { printf '\nStremio Neo: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || fail "this installer is for macOS."

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

say "Downloading Stremio Neo..."
curl -fsSL --retry 3 -o "$TMP/neo.zip" "$ZIP_URL" \
    || fail "the download failed. Check your internet connection and try again."
ditto -x -k "$TMP/neo.zip" "$TMP/unzipped" \
    || fail "the download was damaged. Try again."
[ -x "$TMP/unzipped/$APP_NAME/Contents/MacOS/StremioNeo" ] \
    || fail "the download was incomplete. Try again."

# /Applications is writable for admin accounts; others get ~/Applications.
DEST="/Applications"
if [ ! -w "$DEST" ]; then
    DEST="$HOME/Applications"
    mkdir -p "$DEST"
fi

# Replace any earlier copy, including a blocked one from a browser download.
rm -rf "${DEST:?}/$APP_NAME"
ditto "$TMP/unzipped/$APP_NAME" "$DEST/$APP_NAME"
xattr -dr com.apple.quarantine "$DEST/$APP_NAME" 2>/dev/null || true

say "Installed: $DEST/$APP_NAME"

if [ ! -d "/Applications/Stremio.app" ] && [ ! -d "$HOME/Applications/Stremio.app" ]; then
    say ""
    say "One more step: Stremio Neo runs inside the official Stremio app, which isn't installed."
    say "Install Stremio from the page that just opened, sign in once, then open Stremio Neo from Applications."
    open "https://www.stremio.com/downloads"
    exit 0
fi

say "Opening Stremio Neo. Next time, open it from Applications or Launchpad."
open "$DEST/$APP_NAME"
