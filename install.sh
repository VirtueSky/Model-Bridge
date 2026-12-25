#!/bin/bash
# Installs the latest ModelBridge release on macOS; Update Now in the app keeps it current.
#   curl -fsSL https://raw.githubusercontent.com/VirtueSky/Model-Bridge/main/install.sh | bash
# MODELBRIDGE_INSTALL_DIR overrides the folder (default: /Applications, or
# ~/Applications when /Applications is not writable).
# Modelled on Haze's install.sh (github.com/aprius/Haze, MIT).
set -euo pipefail

REPO="VirtueSky/Model-Bridge"
BUNDLE_ID="com.modelbridge.desktop"

fail() {
  echo "modelbridge: $*" >&2
  exit 1
}

running() {
  [ "$(osascript -e "application id \"$BUNDLE_ID\" is running" 2>/dev/null)" = "true" ]
}

cleanup() {
  hdiutil detach -force -quiet "$tmp/mnt" 2>/dev/null || true
  rm -rf "$tmp" "$staged"
}

# In a function, so a download of this script that is cut short runs nothing.
main() {
  [ "$(uname -s)" = "Darwin" ] || fail "this script is for macOS; download ModelBridge from https://github.com/$REPO/releases"

  local dest json version url sha256 arch
  if [ -n "${MODELBRIDGE_INSTALL_DIR:-}" ]; then
    dest=$MODELBRIDGE_INSTALL_DIR
  elif [ -w /Applications ]; then
    dest=/Applications
  else
    dest="$HOME/Applications"
  fi
  mkdir -p "$dest"

  echo "==> Looking up the latest ModelBridge release"
  json=$(curl -fsSL -H "Accept: application/vnd.github+json" "https://api.github.com/repos/$REPO/releases/latest") ||
    fail "could not reach GitHub (it allows 60 lookups per hour); try again later"
  arch=x64
  [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = "1" ] && arch=arm64
  # JavaScript for Automation ships with macOS, so no jq or python is needed.
  # Releases up to 0.1.4 only have one disk image per architecture.
  read -r version url sha256 < <(osascript -l JavaScript -e '
    function run(argv) {
      const release = JSON.parse(argv[0]);
      const version = release.tag_name.replace(/^v/, "");
      const find = (name) => release.assets.find((a) => a.name === name);
      const asset = find(`ModelBridge_${version}_universal.dmg`) || find(`ModelBridge-${version}-mac-${argv[1]}.dmg`);
      if (!asset) return "";
      return [version, asset.browser_download_url, (asset.digest || "").replace(/^sha256:/, "")].join(" ");
    }' "$json" "$arch") || true
  [ -n "${url:-}" ] || fail "the latest release has no macOS download"
  [ -n "${sha256:-}" ] || fail "the latest release publishes no checksum"

  tmp=$(mktemp -d)
  staged="$dest/.ModelBridge-install.app"
  trap cleanup EXIT

  echo "==> Downloading ModelBridge $version"
  curl -fL --progress-bar -o "$tmp/ModelBridge.dmg" "$url"
  [ "$(shasum -a 256 "$tmp/ModelBridge.dmg" | cut -d' ' -f1)" = "$sha256" ] || fail "the download is corrupt (checksum mismatch)"

  echo "==> Installing to $dest/ModelBridge.app"
  mkdir "$tmp/mnt"
  hdiutil attach -nobrowse -readonly -noautoopen -quiet -mountpoint "$tmp/mnt" "$tmp/ModelBridge.dmg"
  rm -rf "$staged"
  ditto "$tmp/mnt/ModelBridge.app" "$staged"
  # The app is not notarized; without this Gatekeeper refuses to open it.
  xattr -dr com.apple.quarantine "$staged" 2>/dev/null || true

  if running; then
    osascript -e "tell application id \"$BUNDLE_ID\" to quit" >/dev/null 2>&1 || true
    for _ in $(seq 20); do
      running || break
      sleep 0.5
    done
    if running; then
      fail "ModelBridge is still running; quit it from its menu bar icon, then run this again"
    fi
  fi
  rm -rf "$dest/ModelBridge.app"
  mv "$staged" "$dest/ModelBridge.app"

  echo "==> ModelBridge $version is installed"
  if [ -z "${MODELBRIDGE_INSTALL_DIR:-}" ]; then
    open "$dest/ModelBridge.app"
  fi
}

main
