#!/bin/bash
# Runs a command on a hidden GPU display that ends with it: display.sh COMMAND [ARG]...
# DISPLAY_SH_X11=1 offers it X11 instead of Wayland, where Xwayland is installed.
# Its file descriptors pass through, so a browser driven over a pipe works.
set -euo pipefail

# Cut off from the desktop session, so nothing here can raise a notification on it.
export DBUS_SESSION_BUS_ADDRESS=unix:path=/dev/null
unset SESSION_MANAGER

# A private runtime dir: in the user's own, this display would be wayland-0, which GTK apps on an
# X11 desktop try by default.
runtime=${XDG_RUNTIME_DIR:-/run/user/$UID}/browser-skill
mkdir -p -m 700 "$runtime"
export XDG_RUNTIME_DIR=$runtime WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1
export MOZ_ENABLE_WAYLAND=1 GDK_BACKEND=wayland
unset DISPLAY WAYLAND_DISPLAY
# wlroots logs an error per frame on its headless output, so only the command keeps stderr.
exec {err}>&2
export DISPLAY_SH_ERR=$err
exec cage -- bash -c '
  err=$DISPLAY_SH_ERR
  if [[ -n ${DISPLAY_SH_X11:-} && -n ${DISPLAY:-} ]]; then
    export MOZ_ENABLE_WAYLAND=0 GDK_BACKEND=x11
    unset WAYLAND_DISPLAY
  else
    unset DISPLAY
  fi
  unset DISPLAY_SH_ERR DISPLAY_SH_X11
  exec "$@" 2>&"$err" {err}>&-
' _ "$@" 2>/dev/null
