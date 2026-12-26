#!/bin/bash
# The browser binary camoufox.py hands to Playwright: Camoufox on the hidden display.
exec "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/display.sh" "$CAMOUFOX_BIN" "$@"
