#!/bin/bash
# Runs Firefox Developer Edition without the extensions and autoconfig deployed into its install
# dir, on a hidden GPU display. Takes Firefox's own arguments, so anything that wants a Firefox
# binary can be pointed here.
#
#   --headless / -headless / MOZ_HEADLESS   render on the CPU, no display at all
#   BROWSER_VISIBLE=1                       a window on the real desktop
set -euo pipefail

src=/opt/firefox-dev
cache=${XDG_CACHE_HOME:-$HOME/.cache}/browser-skill/firefox

# The mirror is hardlinks, so it costs no space. It is rebuilt when Firefox or this file changes.
stamp=$({ stat -c '%i-%Y' "$src/libxul.so" "$src/omni.ja" "$src/browser/omni.ja"; cat "${BASH_SOURCE[0]}"; } | sha256sum | cut -c1-16)
app=$cache/$stamp
if [[ ! -d $app ]]; then
  mkdir -p "$cache"
  build=$(mktemp -d "$cache/.build-XXXXXX")
  cp -al "$src/." "$build/" || cp -a "$src/." "$build/"
  # Unlink before writing: the files are shared with the real install.
  rm -rf "$build/distribution" "$build/autoconfig" "$build/mozilla.cfg" "$build/defaults/pref/autoconfig.js" "$build/updates"
  mkdir "$build/distribution"
  cat >"$build/distribution/policies.json" <<'JSON'
{
  "policies": {
    "DisableAppUpdate": true,
    "DisableFirefoxStudies": true,
    "DisableTelemetry": true,
    "DontCheckDefaultBrowser": true,
    "NoDefaultBookmarks": true,
    "OverrideFirstRunPage": "",
    "OverridePostUpdatePage": ""
  }
}
JSON
  cat >"$build/defaults/pref/browser-skill.js" <<'JS'
pref("xpinstall.signatures.required", false);
// Light, rather than whatever the desktop theme is. 0 is dark.
pref("layout.css.prefers-color-scheme.content-override", 1);
JS
  # Another launch may have finished the same mirror first.
  mv -T "$build" "$app" || rm -rf "$build"
  for old in "$cache"/*/; do
    old=${old%/}
    [[ $old == "$app" ]] || pgrep -f "^$old/" >/dev/null || rm -rf "$old"
  done
fi

headless=${MOZ_HEADLESS:-}
for arg in "$@"; do
  case $arg in
    --version | -v) exec "$app/firefox" "$@" ;;
    --headless | -headless) headless=1 ;;
  esac
done

if [[ -n ${BROWSER_VISIBLE:-} ]]; then
  exec "$app/firefox" "$@"
fi

if [[ -z $headless ]] && ! command -v cage >/dev/null; then
  echo "browser-skill: cage is not installed, rendering on the CPU" >&2
  headless=1
  set -- --headless "$@"
fi
if [[ -n $headless ]]; then
  # Without a session bus, nothing here can raise a notification on the desktop.
  export DBUS_SESSION_BUS_ADDRESS=unix:path=/dev/null
  unset SESSION_MANAGER
  exec "$app/firefox" "$@"
fi

exec "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/display.sh" "$app/firefox" "$@"
