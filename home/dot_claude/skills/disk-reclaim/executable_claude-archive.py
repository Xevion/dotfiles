#!/usr/bin/env python3
"""Archive idle Claude Code transcripts into per-project tar.zst files, and restore them.

Usage:
  claude-archive.py archive [--min-idle-days N] [--dry-run]
  claude-archive.py list [QUERY]
  claude-archive.py extract SESSION_ID
"""

import argparse
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import time

HOME = os.path.expanduser("~")
PROJECTS = f"{HOME}/.claude/projects"
ARCHIVE = f"{HOME}/.claude/archive"
REGISTRY = f"{HOME}/.claude/sessions"
UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
# A window past zstd's default 128 MiB is what lets subagent transcripts share their repeated prompts.
LONG = "--long=30"


def live_ids():
    ids = set()
    for f in glob.glob(f"{REGISTRY}/*.json"):
        try:
            with open(f) as fh:
                d = json.load(fh)
        except (OSError, json.JSONDecodeError):
            continue
        if os.path.exists(f"/proc/{d.get('pid', -1)}"):
            ids.add(d["sessionId"])
    return ids


def newest_mtime(path):
    if os.path.isfile(path):
        return os.path.getmtime(path)
    newest = os.path.getmtime(path)
    for root, _, files in os.walk(path):
        for name in files:
            try:
                newest = max(newest, os.lstat(os.path.join(root, name)).st_mtime)
            except OSError:
                pass
    return newest


def title(jsonl):
    custom = ai = first = None
    try:
        with open(jsonl, errors="replace") as fh:
            for line in fh:
                if '"custom-title"' in line or '"ai-title"' in line:
                    try:
                        d = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    custom = d.get("customTitle", custom)
                    ai = d.get("aiTitle", ai)
                elif first is None and '"type":"user"' in line:
                    try:
                        c = json.loads(line)["message"]["content"]
                    except (json.JSONDecodeError, KeyError, TypeError):
                        continue
                    if isinstance(c, str) and c.strip() and not c.startswith("<"):
                        first = c.strip().splitlines()[0][:80]
    except OSError:
        pass
    return (custom or ai or first or "").replace("\t", " ")


def sessions(slug_dir):
    """session id -> list of paths (the .jsonl and the same-named dir) inside one project dir."""
    out = {}
    for name in os.listdir(slug_dir):
        sid = name[:-6] if name.endswith(".jsonl") else name
        if UUID.match(sid):
            out.setdefault(sid, []).append(name)
    return out


def human(n):
    for unit in ("B", "K", "M", "G"):
        if n < 1024:
            return f"{n:.1f}{unit}"
        n /= 1024
    return f"{n:.1f}T"


def tree_bytes(path):
    if os.path.isfile(path):
        return os.lstat(path).st_blocks * 512
    return sum(os.lstat(os.path.join(r, f)).st_blocks * 512 for r, _, fs in os.walk(path) for f in fs)


def archive(args):
    live = live_ids()
    cutoff = time.time() - args.min_idle_days * 86400
    stamp = time.strftime("%Y-%m-%d")
    grand_in = grand_out = 0
    for slug in sorted(os.listdir(PROJECTS)):
        slug_dir = f"{PROJECTS}/{slug}"
        if not os.path.isdir(slug_dir):
            continue
        picked = []
        for sid, names in sessions(slug_dir).items():
            if sid in live:
                continue
            last = max(newest_mtime(f"{slug_dir}/{n}") for n in names)
            if last < cutoff:
                picked.append((sid, names, last))
        if not picked:
            continue
        size = sum(tree_bytes(f"{slug_dir}/{n}") for _, names, _ in picked for n in names)
        grand_in += size
        print(f"{slug}: {len(picked)} sessions, {human(size)}")
        if args.dry_run:
            continue

        dest_dir = f"{ARCHIVE}/{slug}"
        os.makedirs(dest_dir, exist_ok=True)
        dest = f"{dest_dir}/{stamp}.tar.zst"
        n = 2
        while os.path.exists(dest):
            dest = f"{dest_dir}/{stamp}-{n}.tar.zst"
            n += 1
        members = [name for _, names, _ in picked for name in names]
        tmp = dest + ".partial"
        tar = subprocess.Popen(["tar", "-C", slug_dir, "-cf", "-", "--null", "-T", "-"],
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        with open(tmp, "wb") as out:
            zst = subprocess.Popen(["zstd", "-19", LONG, "-T0", "-q", "-c"], stdin=tar.stdout, stdout=out)
            tar.stdout.close()
            tar.stdin.write(b"\0".join(m.encode() for m in members) + b"\0")
            tar.stdin.close()
            if tar.wait() != 0 or zst.wait() != 0:
                os.unlink(tmp)
                sys.exit(f"compression failed for {slug}; originals untouched")

        listing = subprocess.run(f"zstd -dc {LONG} -q '{tmp}' | tar -tf -", shell=True,
                                 capture_output=True, text=True)
        listed = {p.rstrip("/").split("/", 1)[0] for p in listing.stdout.splitlines()}
        if listing.returncode != 0 or listed != set(members):
            os.unlink(tmp)
            sys.exit(f"verification failed for {slug}; originals untouched")
        os.rename(tmp, dest)

        with open(f"{dest_dir}/index.tsv", "a") as idx:
            for sid, names, last in picked:
                jsonl = f"{slug_dir}/{sid}.jsonl"
                day = time.strftime("%Y-%m-%d", time.localtime(last))
                idx.write(f"{sid}\t{day}\t{os.path.basename(dest)}\t{title(jsonl)}\n")
        for m in members:
            p = f"{slug_dir}/{m}"
            shutil.rmtree(p) if os.path.isdir(p) and not os.path.islink(p) else os.unlink(p)
        packed = os.path.getsize(dest)
        grand_out += packed
        print(f"  -> {dest} {human(packed)}")
    if args.dry_run:
        print(f"\nwould archive {human(grand_in)}")
    else:
        print(f"\narchived {human(grand_in)} into {human(grand_out)}")


def index_rows():
    for idx in glob.glob(f"{ARCHIVE}/*/index.tsv"):
        slug = os.path.basename(os.path.dirname(idx))
        with open(idx) as fh:
            for line in fh:
                sid, day, arch, ttl = line.rstrip("\n").split("\t", 3)
                yield slug, sid, day, arch, ttl


def list_cmd(args):
    q = (args.query or "").lower()
    for slug, sid, day, arch, ttl in sorted(index_rows(), key=lambda r: r[2]):
        if q in f"{slug} {sid} {ttl}".lower():
            print(f"{day}  {sid}  {slug:<45}  {ttl}")


def extract(args):
    hits = [r for r in index_rows() if r[1].startswith(args.session)]
    if len(hits) != 1:
        sys.exit(f"{len(hits)} archived sessions match {args.session!r}")
    slug, sid, _, arch, ttl = hits[0]
    slug_dir = f"{PROJECTS}/{slug}"
    os.makedirs(slug_dir, exist_ok=True)
    cmd = (f"zstd -dc {LONG} -q '{ARCHIVE}/{slug}/{arch}' | "
           f"tar -C '{slug_dir}' -xf - --wildcards '{sid}.jsonl' '{sid}/*'")
    # The member list differs per session (some have no subagent dir), so a missing pattern is not fatal.
    subprocess.run(cmd, shell=True)
    if not os.path.exists(f"{slug_dir}/{sid}.jsonl"):
        sys.exit(f"extraction failed for {sid}")
    print(f"restored {sid} ({ttl}) into {slug_dir}; resume with: claude --resume {sid}")


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("archive")
    a.add_argument("--min-idle-days", type=float, default=7)
    a.add_argument("--dry-run", action="store_true")
    a.set_defaults(fn=archive)
    ls = sub.add_parser("list")
    ls.add_argument("query", nargs="?")
    ls.set_defaults(fn=list_cmd)
    x = sub.add_parser("extract")
    x.add_argument("session")
    x.set_defaults(fn=extract)
    args = ap.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
