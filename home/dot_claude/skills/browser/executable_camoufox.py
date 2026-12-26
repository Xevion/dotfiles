#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["camoucat==0.5.12"]
# ///
"""Camoufox (now released as Camoucat) for general browsing.

camoufox.py setup            install the paired browser and draw an identity, where missing
camoufox.py mcp [ARG]...     become a Playwright MCP server that drives it
"""

import fcntl
import json
import os
import shutil
import subprocess
import sys
from importlib.metadata import version
from pathlib import Path

# The launcher reports how anti-bot services treat the browser unless told not to.
os.environ["CAMOUCAT_TELEMETRY"] = "0"
os.environ["DO_NOT_TRACK"] = "1"

HERE = Path(__file__).resolve().parent
CACHE = Path.home() / ".cache/browser-skill"
IDENTITY = CACHE / "camoufox-identity.json"
HIDDEN = [str(HERE / "display.sh")] if shutil.which("cage") else []


def installed() -> bool:
    """Whether the paired build is complete. Asks nothing that would download or delete one."""
    from camoucat.exceptions import CamoucatNotInstalled, UnsupportedVersion
    from camoucat.pkgman import PKGMAN

    # Without this marker the launcher deletes its whole folder as leftovers of an old layout,
    # including an install that is still being unpacked.
    if not PKGMAN.multiversion.compat_flag.exists():
        return False
    try:
        PKGMAN.launch_path(PKGMAN.browser_path(download_if_missing=False))
    except (CamoucatNotInstalled, UnsupportedVersion):
        return False
    return True


def install() -> None:
    fetch = [sys.executable, "-m", "camoucat", "fetch"]
    subprocess.run(fetch, check=True)
    if installed():
        return
    # An interrupted install can pass for a finished one, which fetch leaves alone.
    from camoucat.pkgman import PKGMAN

    broken = PKGMAN.multiversion.get_active_path()
    if broken is None:
        sys.exit("camoucat fetch finished without installing a browser")
    shutil.rmtree(broken)
    subprocess.run(fetch, check=True)


def identity() -> dict | None:
    """The saved identity, unless it was drawn for another browser build."""
    try:
        saved = json.loads(IDENTITY.read_text())
    except (OSError, ValueError):
        return None
    if saved["camoucat"] != version("camoucat") or not Path(saved["options"]["executable_path"]).exists():
        return None
    return saved


def draw_identity() -> None:
    """Saves one identity, so sites see the same visitor each time. Runs on the hidden display,
    because the launcher starts the browser to learn which GPU the identity has to match."""
    from camoucat.utils import launch_options

    # Linux, as the host is: its fonts and rendering cannot pass for another system.
    options = launch_options(headless=not HIDDEN, os="linux")
    env = {k: str(v) for k, v in options.pop("env").items() if k.startswith("CAMOU_") or k == "FONTCONFIG_FILE"}
    saved = {"camoucat": version("camoucat"), "env": env, "options": options}
    partial = IDENTITY.with_suffix(".tmp")
    partial.write_text(json.dumps(saved, default=str))
    partial.replace(IDENTITY)


def setup() -> None:
    CACHE.mkdir(parents=True, exist_ok=True)
    with (CACHE / "camoufox.lock").open("w") as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        if not installed():
            install()
        if identity() is None:
            subprocess.run([*HIDDEN, sys.executable, __file__, "draw-identity"], check=True)


def camel(name: str) -> str:
    head, *rest = name.split("_")
    return head + "".join(word.capitalize() for word in rest)


def mcp(args: list[str]) -> None:
    # Never set up from here: every session starts a server, and the browser is a 1.3 GB download.
    saved = identity()
    if saved is None:
        sys.exit(f"Camoufox is not set up, run: {Path(__file__).resolve()} setup")

    options = saved["options"]
    env = {**os.environ, **saved["env"]}
    if HIDDEN:
        env["CAMOUFOX_BIN"] = options["executable_path"]
        options["executable_path"] = str(HERE / "camoufox.sh")
    else:
        # Off the desktop: no window, and no session bus to raise a notification through.
        env["DBUS_SESSION_BUS_ADDRESS"] = "unix:path=/dev/null"
        env.pop("SESSION_MANAGER", None)
    options["headless"] = not HIDDEN
    config = {
        "browser": {
            "browserName": "firefox",
            "isolated": True,
            "launchOptions": {camel(k): v for k, v in options.items() if v is not None},
            # The identity already sets the window size, and a page can see a viewport that disagrees.
            "contextOptions": {"viewport": None},
        },
        # Unnamed screenshots and logs would otherwise land in the project that is open.
        "outputDir": str(CACHE / "camoufox-output"),
        "outputMaxSize": 100_000_000,
        # Off by default for a browser with a window, which this one has on the hidden display.
        "timeouts": {"idle": 1_800_000},
    }
    fd = os.memfd_create("camoufox-mcp", 0)
    os.write(fd, json.dumps(config).encode())
    os.lseek(fd, 0, os.SEEK_SET)
    server = str(HERE / "node_modules/.bin/playwright-mcp")
    os.execvpe("node", ["node", server, "--config", f"/proc/self/fd/{fd}", *args], env)


match sys.argv[1:]:
    case ["setup"]:
        setup()
    case ["draw-identity"]:
        draw_identity()
    case ["mcp", *rest]:
        mcp(rest)
    case _:
        sys.exit(__doc__)
