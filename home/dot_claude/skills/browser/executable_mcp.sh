#!/bin/bash
# Starts a pinned browser MCP server: mcp.sh chrome|firefox|camoufox [server arguments]
# The browser opens on the first tool call, with a throwaway profile, and outlives single calls.
set -euo pipefail

dir=$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")
engine=${1:?usage: mcp.sh chrome|firefox|camoufox}
shift

case $engine in
  chrome)
    chrome=$(bun "$dir/launch.ts" path chrome)
    export CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS=1
    exec node "$dir/node_modules/.bin/chrome-devtools-mcp" \
      --executablePath "$chrome" --headless --isolated --viewport 1280x800 --idleTimeout 30m \
      --no-usage-statistics --no-performance-crux \
      --chromeArg=--use-angle=vulkan --chromeArg=--enable-features=Vulkan --chromeArg=--ignore-gpu-blocklist \
      "$@"
    ;;
  firefox)
    # Selenium Manager takes the driver from PATH; offline, it neither downloads nor reports usage.
    PATH=$(dirname "$(bun "$dir/launch.ts" path geckodriver)"):$PATH
    export PATH SE_OFFLINE=true SE_AVOID_STATS=true
    exec node "$dir/node_modules/.bin/firefox-mcp" \
      --firefoxPath "$dir/firefox.sh" --toolPreset developer "$@"
    ;;
  camoufox)
    exec "$dir/camoufox.py" mcp "$@"
    ;;
  *)
    echo "unknown engine: $engine" >&2
    exit 2
    ;;
esac
