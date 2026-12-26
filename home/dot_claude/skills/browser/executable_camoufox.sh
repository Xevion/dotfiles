#!/bin/bash
# The browser binary camoufox.py hands to Playwright: Camoufox on the hidden display.
# Under Wayland it deadlocks while closing its own popups, such as a permission prompt.
export DISPLAY_SH_X11=1
exec "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/display.sh" "$CAMOUFOX_BIN" "$@"
