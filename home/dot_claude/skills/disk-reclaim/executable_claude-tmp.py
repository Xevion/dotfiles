#!/usr/bin/env python3
"""Map Claude Code scratch dirs under /tmp/claude-<uid> to session titles and kitty tabs.

Usage: claude-tmp.py [--min-mb N] [--json]
"""

import argparse
import glob
import json
import os
import subprocess
import time

UID = os.getuid()
ROOT = f"/tmp/claude-{UID}"
HOME = os.path.expanduser("~")
PROJECTS = f"{HOME}/.claude/projects"
REGISTRY = f"{HOME}/.claude/sessions"


def pid_alive(pid):
    return os.path.exists(f"/proc/{pid}")


def live_sessions():
    """sessionId -> registry entry, for Claude processes still running."""
    out = {}
    for f in glob.glob(f"{REGISTRY}/*.json"):
        try:
            with open(f) as fh:
                d = json.load(fh)
        except (OSError, json.JSONDecodeError):
            continue
        if pid_alive(d.get("pid", -1)):
            out[d["sessionId"]] = d
    return out


def kitty_tabs():
    """pid -> (tab id, tab title) for every foreground process in kitty."""
    try:
        raw = subprocess.run(["kitty", "@", "ls"], capture_output=True, text=True, check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        return {}
    out = {}
    for osw in json.loads(raw):
        for tab in osw["tabs"]:
            for win in tab["windows"]:
                for p in win.get("foreground_processes", []):
                    out[p["pid"]] = (tab["id"], tab["title"])
    return out


def pids_using(path):
    """Pids whose cwd or an open fd lies under path."""
    hits = set()
    prefix = path + "/"
    for proc in glob.glob("/proc/[0-9]*"):
        pid = int(proc.rsplit("/", 1)[1])
        links = [f"{proc}/cwd"] + glob.glob(f"{proc}/fd/*")
        for link in links:
            try:
                tgt = os.readlink(link)
            except OSError:
                continue
            if tgt == path or tgt.startswith(prefix):
                hits.add(pid)
                break
    return hits


def transcript_title(slug, sid):
    """Last custom title, else last AI title, else first prompt, from the transcript."""
    path = f"{PROJECTS}/{slug}/{sid}.jsonl"
    if not os.path.exists(path):
        # The transcript follows a renamed project dir or a mid-session cd; the scratch dir does not.
        moved = glob.glob(f"{PROJECTS}/*/{sid}.jsonl")
        path = moved[0] if moved else path
    custom = ai = first = None
    try:
        mtime = os.path.getmtime(path)
        with open(path, errors="replace") as fh:
            for line in fh:
                if '"custom-title"' in line or '"ai-title"' in line:
                    try:
                        d = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if d.get("type") == "custom-title":
                        custom = d.get("customTitle")
                    elif d.get("type") == "ai-title":
                        ai = d.get("aiTitle")
                elif first is None and '"type":"user"' in line:
                    try:
                        c = json.loads(line)["message"]["content"]
                    except (json.JSONDecodeError, KeyError, TypeError):
                        continue
                    if isinstance(c, str) and not c.startswith("<"):
                        first = c.strip().splitlines()[0][:60]
    except OSError:
        return None, None
    return custom or ai or first, mtime


def scratch_owners():
    """Numbered scratch dir -> sessions whose transcript declares it as their scratchpad."""
    owners = {}
    key = b'"scratchpadDirectory":"' + ROOT.encode() + b"/s/"
    for path in glob.glob(f"{PROJECTS}/*/*.jsonl"):
        slug, name = path.split("/")[-2:]
        try:
            with open(path, "rb") as fh:
                for line in fh:
                    if key not in line:
                        continue
                    try:
                        scratch = json.loads(line)["attachment"]["snapshot"]["scratchpadDirectory"]
                    except (json.JSONDecodeError, KeyError, TypeError):
                        continue
                    owners.setdefault(os.path.dirname(scratch), set()).add((slug, name.removesuffix(".jsonl")))
        except OSError:
            continue
    return owners


def dir_sizes():
    out = subprocess.run(
        ["gdu", "-n", "-p", "-x", "--no-prefix", "--no-color", "--depth", "2", ROOT],
        capture_output=True, text=True,
    ).stdout
    sizes = {}
    for line in out.splitlines():
        size, _, path = line.strip().partition(" ")
        rel = path[len(ROOT) + 1:]
        if rel.count("/") == 1:
            sizes[path] = int(size)
    return sizes


def human(n):
    for unit in ("B", "K", "M", "G"):
        if n < 1024:
            return f"{n:.0f}{unit}" if unit == "B" else f"{n:.1f}{unit}"
        n /= 1024
    return f"{n:.1f}T"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--min-mb", type=float, default=0)
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    live = live_sessions()
    tabs = kitty_tabs()
    owners = scratch_owners()
    rows = []
    for path, size in dir_sizes().items():
        if size < args.min_mb * 1024 * 1024:
            continue
        slug, sid = path[len(ROOT) + 1:].split("/")
        known = True
        if slug == "s":
            # The number is not a session id; only a transcript can say who owns the dir.
            found = [(*transcript_title(*o), *o) for o in owners.get(path, ())]
            known = bool(found)
            if found:
                title, mtime, slug, sid = max(found, key=lambda f: (f[3] in live, f[1] or 0))
            else:
                title = mtime = sid = None
        else:
            title, mtime = transcript_title(slug, sid)
        reg = live.get(sid)
        pid = reg["pid"] if reg else None
        users = pids_using(path)
        tab = tabs.get(pid) if pid else None
        if tab is None:
            tab = next((tabs[p] for p in users if p in tabs), None)
        if reg:
            state = reg.get("status") or "live"
        elif users:
            state = "in-use"
        else:
            state = "dead" if known else "unknown"
        rows.append({
            "size": size, "state": state, "pid": pid, "busy_pids": sorted(users),
            "tab_id": tab[0] if tab else None, "tab": tab[1] if tab else None,
            "name": reg.get("name") if reg else None, "title": title,
            "last_active": time.strftime("%Y-%m-%d", time.localtime(mtime)) if mtime else None,
            "idle_hours": round((time.time() - mtime) / 3600, 1) if mtime else None,
            "project": slug, "session": sid, "path": path,
        })
    rows.sort(key=lambda r: r["size"], reverse=True)

    if args.json:
        print(json.dumps(rows, indent=1))
        return
    for r in rows:
        label = r["tab"] or r["title"] or "(no transcript)"
        where = f"tab {r['tab_id']}" if r["tab_id"] else ""
        idle = f"{r['idle_hours']:.0f}h" if r["idle_hours"] is not None else "?"
        print(f"{human(r['size']):>7}  {r['state']:<7}  {idle:>5}  {where:<8}  {label[:55]:<55}  {r['path']}")
    total = sum(r["size"] for r in rows)
    dead = sum(r["size"] for r in rows if r["state"] == "dead")
    print(f"\ntotal {human(total)}, reclaimable from dead sessions {human(dead)}")


if __name__ == "__main__":
    main()
